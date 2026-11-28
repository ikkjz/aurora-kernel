#include "aurora_layout_tree.h"
#include "aurora_layout_flex.h"
#include "aurora_layout_full.h"
#include "aurora_layout_inline.h"
#include "aurora_layout_inline_core.h"
#include "aurora_kernel.h"

// P2a：盒树构建 + 块级流式布局的 C++ 实现。
// P2c-1：在同一套盒树 / 块级核心上新增 flex 容器布局（layoutFlex）。
// P2b 集成：aurora_layout_full 在同一棵树上继续处理行内格式化——容器几何由 C++
//          计算，行内条目（含预量宽度）与省略号数据由 JS 预先序列化。
//
// 语义逐条对齐 js/layout.js：
//   - createBoxForElement / buildChildren 的盒树规则（含匿名行盒、display:contents 提升、
//     display:none 跳过、空白匿名块清理）；
//   - layoutBlockLike / layoutBlockChildren 的块级几何计算（box-sizing、min/max、
//     width/height auto、margin auto 居中、百分比基准）；
//   - layoutFlex / flexBaseWidth / maxContentWidth 的 flex 主轴伸缩、换行、对齐与固有宽度。
//
// 本阶段不支持的场景统一返回 0 由 JS 回退：
//   - 行内盒与文本测量（P2b 独立导出）、grid/table（后续 P2c 子阶段）；
//   - 浮动、绝对/固定定位、relative 偏移、aspect-ratio、伪元素。
//
// flex 只在 aurora_layout_flex 中启用（gFlexEnabled），aurora_layout_tree 的行为保持不变。

namespace {

const uint32_t NONE = 0xFFFFFFFFu;

const uint32_t MAX_BOXES = 8192;
const uint32_t MAX_NODES = 32768;

enum BoxType {
  BT_BLOCK = 0,
  BT_INLINE,
  BT_INLINE_BLOCK,
  BT_FLEX,
  BT_GRID,
  BT_TABLE,
  BT_ROW,
  BT_CELL,
  BT_GROUP,
  BT_IMAGE,
  BT_CONTROL,
  BT_BR,
  BT_TEXT,
  BT_ANON
};

struct Box {
  uint32_t nodeId;          // NONE 表示匿名盒
  int32_t parent;
  int32_t firstChild;
  int32_t lastChild;
  int32_t nextSibling;
  uint8_t type;
  uint8_t hasNode;
  uint8_t textNonSpace;
  uint8_t definiteH;
  double x, y, w, h;
  double cX, cY, cW, cH;
  double mTop, mBottom;
  double mLeft, mRight;
  double padV;              // padding + border 垂直总和（flex stretch 用）
  double contentBottom;
  double maxW;              // 固有最大内容宽度缓存（对应 JS box._maxW）
  uint8_t maxValid;
};

Box gBoxes[MAX_BOXES];
uint32_t gCount = 0;
const AuroraLtNode* gNodes = 0;
uint32_t gNodeCount = 0;
bool gFail = false;

// flex 扩展：仅 aurora_layout_flex 启用
const AuroraFlexStyle* gFlexMeta = 0;
uint32_t gFlexMetaCount = 0;
bool gFlexEnabled = false;
double gViewportW = 0;

// 行内扩展：仅 aurora_layout_full 启用
const uint8_t* gIn = 0;                   // 输入缓冲区基址（行内负载偏移的基准）
const AuroraLtFullHeader* gFull = 0;
const float* gTextWidths = 0;             // 按节点 id 索引的文本固有宽度表
uint32_t gTextWidthCount = 0;
bool gInlineEnabled = false;

// 行内盒片段映射用的临时表（一次行内格式化内的原子条目数远小于该上限）
const uint32_t MAX_RUN_ATOMS = 512;
const uint32_t MAX_RUN_ITEMS = 8192;
int32_t gAtomBoxOfItem[MAX_RUN_ITEMS];

// flex 布局的临时数组用简单的栈式 bump 分配，嵌套 flex 时按进入前的水位恢复，
// 避免为每层递归预留固定大小的数组（wasm 栈很小）。
const uint32_t FLEX_ARENA_SIZE = 1u << 20;
uint8_t gFlexArena[FLEX_ARENA_SIZE];
uint32_t gFlexArenaTop = 0;

void* flexAlloc(uint32_t bytes) {
  uint32_t a = (gFlexArenaTop + 7u) & ~7u;
  if (bytes > FLEX_ARENA_SIZE || a + bytes > FLEX_ARENA_SIZE) {
    gFail = true;
    return 0;
  }
  gFlexArenaTop = a + bytes;
  return (void*)(gFlexArena + a);
}

inline double maxZero(double v) { return v < 0 ? 0 : v; }

// 向上取整并把负数归零（对应 JS Math.max(0, Math.ceil(v))，不依赖 libm）
double ceilPos(double v) {
  if (v <= 0) return 0;
  double f = (double)(long long)v;
  if (f < v) f += 1.0;
  return f;
}

const AuroraFlexStyle* flexMetaOf(int32_t idx) {
  if (!gFlexMeta) return 0;
  const Box& b = gBoxes[idx];
  if (!b.hasNode || b.nodeId >= gFlexMetaCount) return 0;
  return &gFlexMeta[b.nodeId];
}

inline bool hasFlag(uint16_t flags, uint16_t bit) { return (flags & bit) != 0; }

/* ---------------- 盒树构建 ---------------- */

int32_t createBox(uint32_t nodeId, uint8_t type) {
  if (gCount >= MAX_BOXES) { gFail = true; return -1; }
  int32_t i = (int32_t)gCount++;
  Box& b = gBoxes[i];
  b.nodeId = nodeId;
  b.parent = -1;
  b.firstChild = -1;
  b.lastChild = -1;
  b.nextSibling = -1;
  b.type = type;
  b.hasNode = nodeId == NONE ? 0 : 1;
  b.textNonSpace = 0;
  b.definiteH = 0;
  b.x = b.y = b.w = b.h = 0;
  b.cX = b.cY = b.cW = b.cH = 0;
  b.mTop = b.mBottom = 0;
  b.mLeft = b.mRight = 0;
  b.padV = 0;
  b.contentBottom = 0;
  b.maxW = 0;
  b.maxValid = 0;
  return i;
}

void appendChild(int32_t parent, int32_t child) {
  Box& p = gBoxes[parent];
  Box& c = gBoxes[child];
  c.parent = parent;
  c.nextSibling = -1;
  if (p.lastChild >= 0) gBoxes[p.lastChild].nextSibling = child;
  else p.firstChild = child;
  p.lastChild = child;
}

bool isInlineLevelBox(int32_t idx) {
  const Box& b = gBoxes[idx];
  if (!b.hasNode) return false;   // 匿名盒按块级处理
  const AuroraLtNode& node = gNodes[b.nodeId];
  // 文本节点盒一律按行内级处理（与 JS isInlineLevel 的类型判定一致）
  if (node.nodeKind == AURORA_LT_NODE_TEXT) return true;
  uint16_t d = node.display;
  if (d == AURORA_LT_DISPLAY_INLINE || d == AURORA_LT_DISPLAY_INLINE_BLOCK ||
      d == AURORA_LT_DISPLAY_INLINE_FLEX || d == AURORA_LT_DISPLAY_INLINE_GRID ||
      d == AURORA_LT_DISPLAY_INLINE_TABLE) return true;
  if (d == AURORA_LT_DISPLAY_BLOCK || d == AURORA_LT_DISPLAY_LIST_ITEM ||
      d == AURORA_LT_DISPLAY_FLEX || d == AURORA_LT_DISPLAY_GRID ||
      d == AURORA_LT_DISPLAY_TABLE || d == AURORA_LT_DISPLAY_TABLE_ROW ||
      d == AURORA_LT_DISPLAY_TABLE_CELL || d == AURORA_LT_DISPLAY_TABLE_ROW_GROUP) return false;
  // 未识别 display 回退到盒类型判定
  return b.type == BT_INLINE || b.type == BT_INLINE_BLOCK || b.type == BT_IMAGE ||
         b.type == BT_CONTROL || b.type == BT_BR || b.type == BT_TEXT;
}

void filterAnonymous(uint32_t parent) {  int32_t newFirst = -1;
  int32_t newLast = -1;
  int32_t c = gBoxes[parent].firstChild;
  while (c >= 0) {
    int32_t next = gBoxes[c].nextSibling;
    bool keep = true;
    if (gBoxes[c].type == BT_ANON) {
      keep = false;
      for (int32_t k = gBoxes[c].firstChild; k >= 0; k = gBoxes[k].nextSibling) {
        const Box& kb = gBoxes[k];
        if (kb.type != BT_TEXT || kb.textNonSpace) { keep = true; break; }
      }
    }
    if (keep) {
      gBoxes[c].parent = (int32_t)parent;
      gBoxes[c].nextSibling = -1;
      if (newLast >= 0) gBoxes[newLast].nextSibling = c;
      else newFirst = c;
      newLast = c;
    }
    c = next;
  }
  gBoxes[parent].firstChild = newFirst;
  gBoxes[parent].lastChild = newLast;
}

int32_t buildElement(uint32_t nodeId);

/* ---------------- 行内负载查找（P2b 集成） ---------------- */

// 行内容器的两种键：
//   ordinal == NONE 表示「元素盒自身就是行内容器」（如作为 flex 项的行内元素）；
//   其它值表示该元素下第 ordinal 个匿名行盒。
const AuroraLtInlineHeader* inlineEntryOf(uint32_t ownerNodeId, uint32_t ordinal) {
  if (!gFull || !gIn) return 0;
  if (gFull->inlineTableOff >= 0x10000000u) return 0;
  const AuroraLtInlineEntry* tab = (const AuroraLtInlineEntry*)(gIn + gFull->inlineTableOff);
  for (uint32_t i = 0; i < gFull->inlineTableCount; i++) {
    if (tab[i].ownerNodeId != ownerNodeId || tab[i].ordinal != ordinal) continue;
    if (tab[i].dataOff >= 0x10000000u) return 0;
    return (const AuroraLtInlineHeader*)(gIn + tab[i].dataOff);
  }
  return 0;
}

// 匿名行盒在其父盒子列表中的序号（只数匿名盒）
uint32_t anonOrdinalOf(int32_t idx) {
  int32_t p = gBoxes[idx].parent;
  if (p < 0) return 0;
  uint32_t n = 0;
  for (int32_t c = gBoxes[p].firstChild; c >= 0 && c != idx; c = gBoxes[c].nextSibling) {
    if (gBoxes[c].type == BT_ANON) n++;
  }
  return n;
}

// 行内容器的行内负载：匿名行盒按「父节点 + 序号」查找，元素盒按自身节点查找
const AuroraLtInlineHeader* containerPayload(int32_t idx) {
  const Box& b = gBoxes[idx];
  if (b.type == BT_ANON) {
    int32_t p = b.parent;
    if (p < 0 || !gBoxes[p].hasNode) return 0;
    return inlineEntryOf(gBoxes[p].nodeId, anonOrdinalOf(idx));
  }
  if (!b.hasNode) return 0;
  return inlineEntryOf(b.nodeId, NONE);
}

bool hasInlineChildrenBox(int32_t idx) {
  for (int32_t c = gBoxes[idx].firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    if (isInlineLevelBox(c)) return true;
  }
  return false;
}

void addNode(int32_t boxIdx, uint32_t nodeId, bool wrap, bool skipText, int32_t& run) {
  const AuroraLtNode& cn = gNodes[nodeId];

  if (cn.nodeKind == AURORA_LT_NODE_TEXT) {
    if (skipText) return;
    if (hasFlag(cn.flags, AURORA_LT_FLAG_EMPTY_TEXT)) return;
    // flex 容器中的纯空白文本不生成 flex 项（与 JS 一致）
    if (gBoxes[boxIdx].type == BT_FLEX && !hasFlag(cn.flags, AURORA_LT_FLAG_NONSPACE)) return;
    // 含非空白字符的文本需要行内布局（P2b）。仅有整树全量模式支持，
    // 其余导出整体回退，保持既有行为不变。
    if (hasFlag(cn.flags, AURORA_LT_FLAG_NONSPACE) && !gInlineEnabled) gFail = true;
    int32_t tb = createBox(nodeId, BT_TEXT);
    if (tb < 0) return;
    gBoxes[tb].textNonSpace = hasFlag(cn.flags, AURORA_LT_FLAG_NONSPACE) ? 1 : 0;
    if (wrap) {
      if (run < 0) run = createBox(NONE, BT_ANON);
      if (run >= 0) appendChild(run, tb);
    } else {
      appendChild(boxIdx, tb);
    }
    return;
  }

  if (cn.display == AURORA_LT_DISPLAY_CONTENTS) {
    if (hasFlag(cn.flags, AURORA_LT_FLAG_PSEUDO)) gFail = true;
    for (uint32_t g = cn.firstChild; g != NONE; g = gNodes[g].nextSibling) {
      addNode(boxIdx, g, wrap, skipText, run);
    }
    return;
  }
  if (cn.display == AURORA_LT_DISPLAY_NONE) return;

  int32_t child = buildElement(nodeId);
  if (child < 0) return;

  if (wrap && isInlineLevelBox(child)) {
    if (run < 0) run = createBox(NONE, BT_ANON);
    if (run >= 0) appendChild(run, child);
    else appendChild(boxIdx, child);
  } else {
    if (run >= 0) { appendChild(boxIdx, run); run = -1; }
    appendChild(boxIdx, child);
  }
}

int32_t buildElement(uint32_t nodeId) {
  const AuroraLtNode& n = gNodes[nodeId];
  if (n.display == AURORA_LT_DISPLAY_NONE || n.display == AURORA_LT_DISPLAY_CONTENTS) return -1;

  uint8_t type = BT_BLOCK;
  if (n.tag == AURORA_LT_TAG_IMG || n.tag == AURORA_LT_TAG_SVG) type = BT_IMAGE;
  else if (n.tag == AURORA_LT_TAG_BR) type = BT_BR;
  else if (n.tag == AURORA_LT_TAG_INPUT || n.tag == AURORA_LT_TAG_TEXTAREA ||
           n.tag == AURORA_LT_TAG_SELECT || n.tag == AURORA_LT_TAG_BUTTON) type = BT_CONTROL;
  else {
    switch (n.display) {
      case AURORA_LT_DISPLAY_INLINE: type = BT_INLINE; break;
      case AURORA_LT_DISPLAY_INLINE_BLOCK: type = BT_INLINE_BLOCK; break;
      case AURORA_LT_DISPLAY_FLEX: type = BT_FLEX; break;
      case AURORA_LT_DISPLAY_GRID: type = BT_GRID; break;
      case AURORA_LT_DISPLAY_TABLE: type = BT_TABLE; break;
      case AURORA_LT_DISPLAY_TABLE_ROW: type = BT_ROW; break;
      case AURORA_LT_DISPLAY_TABLE_CELL: type = BT_CELL; break;
      case AURORA_LT_DISPLAY_TABLE_ROW_GROUP: type = BT_GROUP; break;
      default: type = BT_BLOCK; break;
    }
  }

  int32_t idx = createBox(nodeId, type);
  if (idx < 0) return -1;

  // 伪元素会额外生成盒，本阶段不支持
  if (hasFlag(n.flags, AURORA_LT_FLAG_PSEUDO)) gFail = true;

  const bool wrap = type == BT_BLOCK || type == BT_FLEX || type == BT_GRID ||
                    type == BT_CELL || type == BT_INLINE_BLOCK || type == BT_GROUP;
  const bool skipText = type == BT_TABLE || type == BT_ROW || type == BT_GROUP;

  int32_t run = -1;
  for (uint32_t c = n.firstChild; c != NONE; c = gNodes[c].nextSibling) {
    addNode(idx, c, wrap, skipText, run);
  }
  if (run >= 0) appendChild(idx, run);

  if (wrap) filterAnonymous((uint32_t)idx);
  return idx;
}

/* ---------------- 长度解析 ---------------- */

// 返回 false 表示遇到不支持的长度（calc/min/max 等），调用方整体回退
inline bool resolvePx(const AuroraLength& L, double base, bool hasBase, double& out) {
  switch (L.kind) {
    case AURORA_LEN_PX:
      out = (double)L.value;
      return true;
    case AURORA_LEN_PERCENT:
      if (!hasBase) return false;
      out = base * (double)L.value / 100.0;
      return true;
    case AURORA_LEN_AUTO:
    case AURORA_LEN_ZERO:
      out = 0;
      return true;
    default:
      return false;
  }
}

struct Edge {
  double px;
  bool autoFlag;
  bool ok;
};

Edge resolveEdge(const AuroraLength& L, double base) {
  Edge e;
  e.px = 0;
  e.autoFlag = L.kind == AURORA_LEN_AUTO;
  e.ok = true;
  if (L.kind == AURORA_LEN_AUTO) return e;
  double v = 0;
  if (!resolvePx(L, base, true, v)) e.ok = false;
  else e.px = v;
  return e;
}

/* ---------------- 布局 ---------------- */

// forcedW >= 0 表示由 flex 主轴分配强制指定的内容宽度；flexItem 表示该项处于 flex 容器内，
// 此时 auto 外边距按 0 处理（与 JS opts.flexItem 一致）。
// shrinkToFit 对应 JS 的 opts.shrinkToFit（inline-block / 行内流里的块级原子盒）。
void layoutBox(int32_t idx, double cbx, double cby, double cbw, bool hasCbH, double cbh,
               double forcedW, bool flexItem, bool shrinkToFit);
void layoutFlex(int32_t idx);
void layoutAnon(int32_t idx, double cbx, double cby, double cbw, double forcedW);
void layoutInlineContainer(int32_t idx);
void shiftBox(int32_t idx, double dx, double dy);
double intrinsicWidth(int32_t idx, double vpW);

void layoutBlockLike(int32_t idx, double cbx, double cby, double cbw, bool hasCbH, double cbh,
                     double forcedW, bool flexItem, bool shrinkToFit) {
  Box& box = gBoxes[idx];
  const AuroraLtNode& n = gNodes[box.nodeId];

  // 浮动 / relative 偏移 / aspect-ratio 不在 P2a 范围
  if (hasFlag(n.flags, AURORA_LT_FLAG_FLOAT) ||
      hasFlag(n.flags, AURORA_LT_FLAG_REL_OFFSET) ||
      hasFlag(n.flags, AURORA_LT_FLAG_ASPECT)) {
    gFail = true;
    return;
  }

  // 边距：水平与垂直的百分比基准都是包含块宽度（与 resolveEdges 一致）
  Edge mL = resolveEdge(n.margin[3], cbw);
  Edge mR = resolveEdge(n.margin[1], cbw);
  Edge mT = resolveEdge(n.margin[0], cbw);
  Edge mB = resolveEdge(n.margin[2], cbw);
  Edge pT = resolveEdge(n.padding[0], cbw);
  Edge pR = resolveEdge(n.padding[1], cbw);
  Edge pB = resolveEdge(n.padding[2], cbw);
  Edge pL = resolveEdge(n.padding[3], cbw);
  if (!mL.ok || !mR.ok || !mT.ok || !mB.ok || !pT.ok || !pR.ok || !pB.ok || !pL.ok) {
    gFail = true;
    return;
  }
  double padT = pT.px < 0 ? 0 : pT.px;
  double padR = pR.px < 0 ? 0 : pR.px;
  double padB = pB.px < 0 ? 0 : pB.px;
  double padL = pL.px < 0 ? 0 : pL.px;
  double borT = n.border[0] < 0 ? 0 : n.border[0];
  double borR = n.border[1] < 0 ? 0 : n.border[1];
  double borB = n.border[2] < 0 ? 0 : n.border[2];
  double borL = n.border[3] < 0 ? 0 : n.border[3];

  double padH = padL + padR;
  double padV = padT + padB;
  double borH = borL + borR;
  double borV = borT + borB;
  const bool bs = n.boxSizing == 1;

  double contentW = 0;
  bool hasWidth = false;
  bool explicitWidth = false;
  if (forcedW >= 0) {
    // flex 主轴分配结果优先于 style.width（JS: opts.forcedContentWidth 最先判断）
    contentW = forcedW;
    hasWidth = true;
    explicitWidth = true;
  } else if (n.width.kind == AURORA_LEN_PX || n.width.kind == AURORA_LEN_PERCENT) {
    explicitWidth = true;
    hasWidth = true;
    double wp = 0;
    if (!resolvePx(n.width, cbw, true, wp)) { gFail = true; return; }
    contentW = bs ? wp - padH - borH : wp;
  } else if (n.width.kind == AURORA_LEN_UNSUPPORTED) {
    gFail = true;
    return;
  }

  if (!hasWidth) {
    double ml0 = mL.autoFlag ? 0 : mL.px;
    double mr0 = mR.autoFlag ? 0 : mR.px;
    // inline-block / 行内流里的块级原子盒按 shrink-to-fit 取固有宽度（与 JS 一致）
    if (shrinkToFit || box.type == BT_INLINE_BLOCK) {
      double avail = cbw - ml0 - mr0 - padH - borH;
      if (avail < 0) avail = 0;
      double mc = intrinsicWidth(idx, gViewportW) - padH - borH;
      if (mc < 0) mc = 0;
      contentW = mc < avail ? mc : avail;
    } else {
      contentW = cbw - ml0 - mr0 - padH - borH;
    }
  }
  if (contentW < 0) contentW = 0;

  if (n.minWidth.kind == AURORA_LEN_PX || n.minWidth.kind == AURORA_LEN_PERCENT) {
    double v = 0;
    if (!resolvePx(n.minWidth, cbw, true, v)) { gFail = true; return; }
    double lim = bs ? v - padH - borH : v;
    if (contentW < lim) contentW = lim;
  }
  if (n.maxWidth.kind == AURORA_LEN_PX || n.maxWidth.kind == AURORA_LEN_PERCENT) {
    double v = 0;
    if (!resolvePx(n.maxWidth, cbw, true, v)) { gFail = true; return; }
    double lim = bs ? v - padH - borH : v;
    if (contentW > lim) contentW = lim;
  }
  if (contentW < 0) contentW = 0;

  double outerW = contentW + padH + borH;
  double ml = mL.autoFlag ? 0 : mL.px;
  double mr = mR.autoFlag ? 0 : mR.px;
  if (flexItem) {
    // flex 项内的 auto 外边距按 0 处理，不参与居中计算
    ml = mL.autoFlag ? 0 : mL.px;
    mr = mR.autoFlag ? 0 : mR.px;
  } else if (mL.autoFlag && mR.autoFlag) {
    if (explicitWidth) {
      double free = cbw - outerW;
      ml = mr = free > 0 ? free / 2 : 0;
    } else {
      ml = 0;
      mr = 0;
    }
  } else if (mL.autoFlag) {
    ml = cbw - outerW - mr;
    if (ml < 0) ml = 0;
  } else if (mR.autoFlag) {
    mr = cbw - outerW - ml;
    if (mr < 0) mr = 0;
  }

  box.mTop = mT.px;
  box.mBottom = mB.px;
  box.mLeft = ml;
  box.mRight = mr;
  box.padV = padV + borV;
  box.x = cbx + ml;
  box.y = cby + mT.px;
  box.w = outerW;
  box.cX = box.x + borL + padL;
  box.cY = box.y + borT + padT;
  box.cW = contentW;

  double contentH = 0;
  bool definite = false;
  bool heightPercent = n.height.kind == AURORA_LEN_PERCENT;
  if (n.height.kind == AURORA_LEN_PX || (heightPercent && hasCbH)) {
    double hp = 0;
    if (!resolvePx(n.height, cbh, hasCbH, hp)) { gFail = true; return; }
    contentH = bs ? hp - padV - borV : hp;
    if (contentH < 0) contentH = 0;
    definite = true;
  } else if (n.height.kind == AURORA_LEN_UNSUPPORTED) {
    gFail = true;
    return;
  }
  box.definiteH = definite ? 1 : 0;
  box.cH = contentH;
  box.h = contentH + padV + borV;

  if (box.type == BT_FLEX) {
    // flex 容器：子项由 layoutFlex 自行定位（含主轴分配、换行、对齐）
    layoutFlex(idx);
    if (gFail) return;
  } else if (gInlineEnabled && hasInlineChildrenBox(idx)) {
    // 行内容器（作为 flex 项的行内元素等）：几何已定，只做行内格式化
    layoutInlineContainer(idx);
    if (gFail) return;
  } else {
    // 块级子布局（块级子盒或承载行内内容的匿名行盒）
    double y = box.cY;
    double bottom = y;
    for (int32_t c = box.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
      Box& child = gBoxes[c];
      bool allowed = child.type == BT_BLOCK ||
                     (gFlexEnabled && child.type == BT_FLEX) ||
                     (gInlineEnabled && child.type == BT_ANON);
      if (!allowed) {
        gFail = true;
        return;
      }
      layoutBox(c, box.cX, y, box.cW, definite, contentH, -1.0, false, false);
      double mb = child.mBottom;
      double childBottom = child.y + child.h + mb;
      if (childBottom > bottom) bottom = childBottom;
      y = childBottom;
    }
    box.contentBottom = bottom > box.cY ? bottom : box.cY;
  }

  if (!definite) {
    contentH = box.contentBottom - box.cY;
    if (contentH < 0) contentH = 0;
  }

  if (n.minHeight.kind == AURORA_LEN_PX ||
      (n.minHeight.kind == AURORA_LEN_PERCENT && hasCbH)) {
    double v = 0;
    if (!resolvePx(n.minHeight, cbh, hasCbH, v)) { gFail = true; return; }
    double lim = bs ? v - padV - borV : v;
    if (contentH < lim) contentH = lim;
  }
  if (n.maxHeight.kind == AURORA_LEN_PX ||
      (n.maxHeight.kind == AURORA_LEN_PERCENT && hasCbH)) {
    double v = 0;
    if (!resolvePx(n.maxHeight, cbh, hasCbH, v)) { gFail = true; return; }
    double lim = bs ? v - padV - borV : v;
    if (contentH > lim) contentH = lim;
  }
  if (contentH < 0) contentH = 0;
  box.cH = contentH;
  box.h = contentH + padV + borV;
}

void layoutBox(int32_t idx, double cbx, double cby, double cbw, bool hasCbH, double cbh,
               double forcedW, bool flexItem, bool shrinkToFit) {
  Box& box = gBoxes[idx];
  if (box.type == BT_ANON) {
    layoutAnon(idx, cbx, cby, cbw, forcedW);
    return;
  }
  bool allowed = box.type == BT_BLOCK || (gFlexEnabled && box.type == BT_FLEX) ||
                 (gInlineEnabled && (box.type == BT_INLINE || box.type == BT_INLINE_BLOCK));
  if (!allowed) {
    gFail = true;
    return;
  }
  layoutBlockLike(idx, cbx, cby, cbw, hasCbH, cbh, forcedW, flexItem, shrinkToFit);
}

/* ---------------- 行内格式化接入（P2b 集成） ---------------- */

// 原子盒的水平内边距 + 边框（重排时换算 forcedContentWidth）
bool atomPadH(int32_t idx, double cbw, double& padH) {
  padH = 0;
  if (!gBoxes[idx].hasNode) return true;
  const AuroraLtNode& n = gNodes[gBoxes[idx].nodeId];
  Edge pL = resolveEdge(n.padding[3], cbw);
  Edge pR = resolveEdge(n.padding[1], cbw);
  if (!pL.ok || !pR.ok) return false;
  padH = maxZero(pL.px) + maxZero(pR.px) + maxZero(n.border[3]) + maxZero(n.border[1]);
  return true;
}

// 收集行内流里的原子盒（与 JS collectInlineItems 的遍历顺序一致，只下钻行内元素）
void collectAtoms(int32_t idx, int32_t* out, uint32_t cap, uint32_t& n) {
  for (int32_t c = gBoxes[idx].firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    uint8_t t = gBoxes[c].type;
    if (t == BT_TEXT || t == BT_BR) continue;
    if (t == BT_INLINE) {
      collectAtoms(c, out, cap, n);
      if (gFail) return;
      continue;
    }
    if (n >= cap) { gFail = true; return; }
    out[n++] = c;
  }
}

// 行断之前先排版原子盒（JS 在 collectInlineItems 中做同样的事）
void layoutRunAtoms(int32_t idx, double contentW) {
  int32_t atoms[MAX_RUN_ATOMS];
  uint32_t n = 0;
  collectAtoms(idx, atoms, MAX_RUN_ATOMS, n);
  if (gFail) return;
  for (uint32_t i = 0; i < n; i++) {
    int32_t a = atoms[i];
    bool shrink = gBoxes[a].type == BT_BLOCK || gBoxes[a].type == BT_INLINE_BLOCK;
    layoutBox(a, 0.0, 0.0, contentW, false, 0.0, -1.0, false, shrink);
    if (gFail) return;
    // 被压成 0 宽时按固有宽度重排（与 JS collectInlineItems 的兜底一致）
    if (gBoxes[a].w == 0) {
      double mw = intrinsicWidth(a, gViewportW);
      if (gFail) return;
      if (mw > 1) {
        double padH = 0;
        if (!atomPadH(a, contentW, padH)) { gFail = true; return; }
        double fw = ceilPos(mw) - padH;
        if (fw < 0) fw = 0;
        layoutBox(a, 0.0, 0.0, contentW, false, 0.0, fw, false, shrink);
        if (gFail) return;
      }
    }
  }
}

// 原子条目与原子盒按出现顺序对应；随后按行内片段落点平移原子盒
bool placeRunAtoms(int32_t idx, const AuroraLtInlineHeader* h) {
  if (h->itemCount > MAX_RUN_ITEMS) return false;
  if (h->itemOff >= 0x10000000u) return false;
  const AuroraLtInlineItem* items =
      (const AuroraLtInlineItem*)((const uint8_t*)h + h->itemOff);

  int32_t atoms[MAX_RUN_ATOMS];
  uint32_t n = 0;
  collectAtoms(idx, atoms, MAX_RUN_ATOMS, n);
  if (gFail) return false;

  uint32_t ai = 0;
  for (uint32_t i = 0; i < h->itemCount; i++) {
    if (items[i].kind != AURORA_LT_INLINE_ATOMIC) {
      gAtomBoxOfItem[i] = -1;
      continue;
    }
    if (ai >= n) return false;
    gAtomBoxOfItem[i] = atoms[ai++];
  }

  const uint32_t placed = aurora_inline_core::lastAtomicCount();
  for (uint32_t i = 0; i < placed; i++) {
    uint32_t itemIndex = 0;
    float x = 0, y = 0;
    if (!aurora_inline_core::lastAtomic(i, itemIndex, x, y)) break;
    int32_t a = itemIndex < h->itemCount ? gAtomBoxOfItem[itemIndex] : -1;
    if (a < 0) continue;
    Box& ab = gBoxes[a];
    shiftBox(a, (double)x - ab.x, (double)y - ab.y);
  }
  return true;
}

// 匿名行盒：无盒模型，铺满包含块内容区，仅做行内格式化
void layoutAnon(int32_t idx, double cbx, double cby, double cbw, double forcedW) {
  Box& box = gBoxes[idx];
  const AuroraLtInlineHeader* h = containerPayload(idx);
  if (!h) { gFail = true; return; }

  double contentW = forcedW >= 0 ? forcedW : cbw;
  if (contentW < 0) contentW = 0;
  box.mTop = box.mBottom = box.mLeft = box.mRight = 0;
  box.padV = 0;
  box.x = cbx;
  box.y = cby;
  box.w = contentW;
  box.cX = cbx;
  box.cY = cby;
  box.cW = contentW;
  box.definiteH = 0;
  box.cH = 0;
  box.h = 0;

  layoutRunAtoms(idx, contentW);
  if (gFail) return;
  if (!aurora_inline_core::compute((const uint8_t*)h, 0, 0, false, true,
                                   (float)box.cX, (float)box.cY, (float)box.cW)) {
    gFail = true;
    return;
  }
  if (!placeRunAtoms(idx, h)) { gFail = true; return; }

  double bottom = (double)aurora_inline_core::lastContentBottom();
  if (bottom < box.cY) bottom = box.cY;
  box.contentBottom = bottom;
  box.cH = bottom - box.cY;
  box.h = box.cH;
}

// 元素盒自身就是行内容器（如作为 flex 项的行内元素）：几何已在 layoutBlockLike 中确定
void layoutInlineContainer(int32_t idx) {
  Box& box = gBoxes[idx];
  const AuroraLtInlineHeader* h = containerPayload(idx);
  if (!h) { gFail = true; return; }

  layoutRunAtoms(idx, box.cW);
  if (gFail) return;
  if (!aurora_inline_core::compute((const uint8_t*)h, 0, 0, false, true,
                                   (float)box.cX, (float)box.cY, (float)box.cW)) {
    gFail = true;
    return;
  }
  if (!placeRunAtoms(idx, h)) { gFail = true; return; }

  double bottom = (double)aurora_inline_core::lastContentBottom();
  if (bottom < box.cY) bottom = box.cY;
  box.contentBottom = bottom;
}

/* ---------------- Flex 布局（P2c-1） ---------------- */

// 平移子树（对应 JS shiftBox；本阶段没有行盒/滚动，只需移动盒几何）
void shiftBox(int32_t idx, double dx, double dy) {
  if (dx == 0 && dy == 0) return;
  Box& b = gBoxes[idx];
  b.x += dx;
  b.y += dy;
  b.cX += dx;
  b.cY += dy;
  for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    shiftBox(c, dx, dy);
  }
}

// padding + border 的垂直总和（对应 JS item.padding.top+... 的展开）
double padVOf(int32_t idx, double cbw) {
  const Box& b = gBoxes[idx];
  if (!b.hasNode) return 0;   // 匿名行盒没有盒模型
  const AuroraLtNode& n = gNodes[b.nodeId];
  Edge pT = resolveEdge(n.padding[0], cbw);
  Edge pB = resolveEdge(n.padding[2], cbw);
  if (!pT.ok || !pB.ok) { gFail = true; return 0; }
  return maxZero(pT.px) + maxZero(pB.px) + maxZero(n.border[0]) + maxZero(n.border[2]);
}

// 子盒水平外边距总和（对应 JS maxContentWidth 内的 marginX）
double marginXOf(int32_t idx, double baseW) {
  const Box& b = gBoxes[idx];
  if (!b.hasNode) return 0;   // 匿名行盒没有外边距
  const AuroraLtNode& n = gNodes[b.nodeId];
  Edge mL = resolveEdge(n.margin[3], baseW);
  Edge mR = resolveEdge(n.margin[1], baseW);
  if (!mL.ok || !mR.ok) { gFail = true; return 0; }
  return (mL.autoFlag ? 0 : mL.px) + (mR.autoFlag ? 0 : mR.px);
}

// 固有最大内容宽度（对应 JS maxContentWidth）：覆盖块级 / flex / 行内容器。
// 百分比宽度按视口宽度解析（与 JS 一致），结果缓存在 box.maxW。
double intrinsicWidth(int32_t idx, double vpW) {
  Box& b = gBoxes[idx];
  if (b.maxValid) return b.maxW;
  b.maxValid = 1;
  b.maxW = 0;

  // 文本盒：宽度取输入中的按节点 id 索引的固有宽度表（由 JS 用同一测量函数给出）
  if (b.hasNode && gNodes[b.nodeId].nodeKind == AURORA_LT_NODE_TEXT) {
    if (!gTextWidths || b.nodeId >= gTextWidthCount) { gFail = true; return 0; }
    b.maxW = maxZero((double)gTextWidths[b.nodeId]);
    return b.maxW;
  }

  double padH = 0;
  const AuroraLtNode* np = 0;
  if (b.hasNode) {
    np = &gNodes[b.nodeId];
    Edge pT = resolveEdge(np->padding[0], vpW);
    Edge pR = resolveEdge(np->padding[1], vpW);
    Edge pB = resolveEdge(np->padding[2], vpW);
    Edge pL = resolveEdge(np->padding[3], vpW);
    if (!pT.ok || !pR.ok || !pB.ok || !pL.ok) { gFail = true; return 0; }
    padH = maxZero(pL.px) + maxZero(pR.px) +
           maxZero(np->border[3]) + maxZero(np->border[1]);
  } else if (b.type != BT_ANON) {
    gFail = true;
    return 0;
  }

  double width = 0;
  bool decided = false;
  if (np && (np->width.kind == AURORA_LEN_PX || np->width.kind == AURORA_LEN_PERCENT)) {
    double wp = 0;
    if (!resolvePx(np->width, vpW, true, wp)) { gFail = true; return 0; }
    width = np->boxSizing == 1 ? wp : wp + padH;
    decided = true;
  } else if (np && np->width.kind == AURORA_LEN_UNSUPPORTED) {
    // JS：解析失败时宽度退化为 padding + border
    width = padH;
    decided = true;
  }

  if (!decided) {
    if (b.type == BT_ANON || b.type == BT_INLINE || b.type == BT_INLINE_BLOCK) {
      // 行内容器：各子盒固有宽度之和（对应 JS maxContentWidth 的 inlineSum）
      double inlineSum = 0;
      double blockMax = 0;
      for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
        double cw = intrinsicWidth(c, vpW) + marginXOf(c, vpW);
        if (gFail) return 0;
        if (isInlineLevelBox(c)) inlineSum += cw;
        else if (cw > blockMax) blockMax = cw;
      }
      double content = inlineSum > blockMax ? inlineSum : blockMax;
      width = content + padH;
    } else if (b.type == BT_BLOCK || b.type == BT_FLEX) {
      bool row = false;
      if (b.type == BT_FLEX) {
        const AuroraFlexStyle* fm = flexMetaOf(idx);
        if (!fm) { gFail = true; return 0; }
        row = fm->direction == AURORA_FLEX_DIR_ROW ||
              fm->direction == AURORA_FLEX_DIR_ROW_REVERSE;
      }
      double content = 0;
      for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
        double cw = intrinsicWidth(c, vpW) + marginXOf(c, vpW);
        if (gFail) return 0;
        if (row) content += cw;
        else if (cw > content) content = cw;
      }
      width = content + padH;
    } else {
      gFail = true;
      return 0;
    }
  }
  b.maxW = maxZero(width);
  return b.maxW;
}

struct FlexBaseRes {
  double content;
  double padH;
  double ml;
  double mr;
  double outer;
  bool ok;
};

// 对应 JS flexBaseWidth：返回内容宽、内边距宽、外边距与外壳宽
FlexBaseRes flexBaseOf(int32_t idx, double cbw) {
  FlexBaseRes r;
  r.content = r.padH = r.ml = r.mr = r.outer = 0;
  r.ok = false;
  const Box& b = gBoxes[idx];
  if (!b.hasNode) {
    // 匿名行盒作为 flex 项：无盒模型，基准宽度取行内固有宽度
    if (b.type != BT_ANON) return r;
    double avail = cbw < 0 ? 0 : cbw;
    double mc = ceilPos(intrinsicWidth(idx, gViewportW));
    if (gFail) return r;
    double content = mc < avail ? mc : avail;
    r.content = maxZero(content);
    r.outer = r.content;
    r.ok = true;
    return r;
  }
  const AuroraLtNode& n = gNodes[b.nodeId];

  Edge mL = resolveEdge(n.margin[3], cbw);
  Edge mR = resolveEdge(n.margin[1], cbw);
  Edge pT = resolveEdge(n.padding[0], cbw);
  Edge pR = resolveEdge(n.padding[1], cbw);
  Edge pB = resolveEdge(n.padding[2], cbw);
  Edge pL = resolveEdge(n.padding[3], cbw);
  if (!mL.ok || !mR.ok || !pT.ok || !pR.ok || !pB.ok || !pL.ok) return r;

  double padH = maxZero(pL.px) + maxZero(pR.px) +
                maxZero(n.border[3]) + maxZero(n.border[1]);
  double ml = mL.autoFlag ? 0 : mL.px;
  double mr = mR.autoFlag ? 0 : mR.px;

  double content = 0;
  bool have = false;
  if (n.width.kind == AURORA_LEN_PX || n.width.kind == AURORA_LEN_PERCENT) {
    double wp = 0;
    if (!resolvePx(n.width, cbw, true, wp)) return r;
    content = n.boxSizing == 1 ? wp - padH : wp;
    have = true;
  } else if (n.width.kind == AURORA_LEN_AUTO || n.width.kind == AURORA_LEN_ZERO) {
    const AuroraFlexStyle* fm = flexMetaOf(idx);
    if (fm && (fm->flexBasis.kind == AURORA_LEN_PX || fm->flexBasis.kind == AURORA_LEN_PERCENT)) {
      double bp = 0;
      if (!resolvePx(fm->flexBasis, cbw, true, bp)) return r;
      content = bp;
      have = true;
    }
  }
  if (!have) {
    double mc = ceilPos(intrinsicWidth(idx, gViewportW) - padH);
    double avail = cbw - padH - ml - mr;
    if (avail < 0) avail = 0;
    content = mc < avail ? mc : avail;
  }
  if (content < 0) content = 0;

  r.content = content;
  r.padH = padH;
  r.ml = ml;
  r.mr = mr;
  r.outer = content + padH + ml + mr;
  r.ok = true;
  return r;
}

// flex 项的样式：匿名行盒继承容器的 flex 属性（JS 匿名盒克隆父级样式）
const AuroraFlexStyle* itemMetaOf(int32_t it, const AuroraFlexStyle* containerMeta) {
  if (gBoxes[it].hasNode) return flexMetaOf(it);
  return containerMeta;
}

// 对应 JS layoutFlex：按举措逐条移植 row / column 两个分支。
void layoutFlex(int32_t idx) {
  Box& box = gBoxes[idx];
  const AuroraFlexStyle* fm = flexMetaOf(idx);
  if (!fm) { gFail = true; return; }

  const bool isRow = fm->direction == AURORA_FLEX_DIR_ROW ||
                     fm->direction == AURORA_FLEX_DIR_ROW_REVERSE;
  const bool isReverse = fm->direction == AURORA_FLEX_DIR_ROW_REVERSE ||
                         fm->direction == AURORA_FLEX_DIR_COLUMN_REVERSE;
  const bool wrap = fm->wrap == AURORA_FLEX_WRAP_WRAP ||
                    fm->wrap == AURORA_FLEX_WRAP_WRAP_REVERSE;
  const uint8_t justify = fm->justify;

  // gap：百分比按视口宽度解析；无法解析时按 0（与 JS gapValue 返回 0 一致）
  double gap = 0;
  {
    const AuroraLength& gl = isRow ? fm->columnGap : fm->rowGap;
    if (gl.kind == AURORA_LEN_PX || gl.kind == AURORA_LEN_PERCENT) {
      if (!resolvePx(gl, gViewportW, true, gap)) gap = 0;
    }
  }

  uint32_t save = gFlexArenaTop;

  uint32_t n = 0;
  for (int32_t c = box.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    uint8_t t = gBoxes[c].type;
    bool ok = t == BT_BLOCK || t == BT_FLEX ||
              (gInlineEnabled && (t == BT_ANON || t == BT_INLINE || t == BT_INLINE_BLOCK));
    if (!ok) { gFail = true; gFlexArenaTop = save; return; }
    n++;
  }

  int32_t* items = 0;
  double* baseContent = 0;
  double* baseOuter = 0;
  double* shrinkF = 0;
  uint32_t* groupEnd = 0;
  if (n > 0) {
    items = (int32_t*)flexAlloc(n * (uint32_t)sizeof(int32_t));
    baseContent = (double*)flexAlloc(n * (uint32_t)sizeof(double));
    baseOuter = (double*)flexAlloc(n * (uint32_t)sizeof(double));
    shrinkF = (double*)flexAlloc(n * (uint32_t)sizeof(double));
    groupEnd = (uint32_t*)flexAlloc((n + 1) * (uint32_t)sizeof(uint32_t));
    if (gFail || !items || !baseContent || !baseOuter || !shrinkF || !groupEnd) {
      gFlexArenaTop = save;
      return;
    }
  }

  uint32_t k = 0;
  for (int32_t c = box.firstChild; c >= 0; c = gBoxes[c].nextSibling) items[k++] = c;

  if (isRow) {
    for (uint32_t i = 0; i < n; i++) {
      FlexBaseRes fb = flexBaseOf(items[i], box.cW);
      const AuroraFlexStyle* im = itemMetaOf(items[i], fm);
      if (!fb.ok || !im) { gFail = true; gFlexArenaTop = save; return; }
      baseContent[i] = fb.content;
      baseOuter[i] = fb.outer;
      shrinkF[i] = im->shrink * fb.content;
    }

    uint32_t groupCount = 0;
    if (wrap) {
      uint32_t start = 0;
      double sum = 0;
      for (uint32_t i = 0; i < n; i++) {
        double outer = baseOuter[i];
        if (i > start && sum + gap + outer > box.cW + 0.5) {
          groupEnd[groupCount++] = i;
          start = i;
          sum = 0;
        }
        if (i > start) sum += gap;
        sum += outer;
      }
      if (n > start) groupEnd[groupCount++] = n;
    } else {
      groupEnd[0] = n;
      groupCount = 1;
    }

    double y = box.cY;
    uint32_t start = 0;
    for (uint32_t gi = 0; gi < groupCount; gi++) {
      uint32_t end = groupEnd[gi];
      uint32_t len = end - start;

      double baseTotal = 0;
      double growSum = 0;
      double shrinkSum = 0;
      for (uint32_t q = start; q < end; q++) {
        baseTotal += baseOuter[q];
        const AuroraFlexStyle* im = itemMetaOf(items[q], fm);
        if (!im) { gFail = true; gFlexArenaTop = save; return; }
        growSum += im->grow;
        shrinkSum += shrinkF[q];
      }
      if (len > 1) baseTotal += gap * (double)(len - 1);

      double free = box.cW - baseTotal;
      double cursor = box.cX;
      for (uint32_t q = start; q < end; q++) {
        int32_t it = items[q];
        const AuroraFlexStyle* im = itemMetaOf(it, fm);
        double c = baseContent[q];
        if (free > 0 && growSum > 0) {
          c += free * (im->grow / growSum);
        } else if (free < 0 && shrinkSum > 0) {
          c += free * (shrinkF[q] / shrinkSum);
        }
        c = maxZero(c);

        layoutBox(it, cursor, y, box.cW, false, 0, c, true, false);
        if (gFail) { gFlexArenaTop = save; return; }
        Box& ib = gBoxes[it];

        // margin-left:auto：把该项推到行尾（匿名行盒没有外边距）
        if (ib.hasNode) {
          const AuroraLtNode& inode = gNodes[ib.nodeId];
          Edge mlEdge = resolveEdge(inode.margin[3], box.cW);
          if (!mlEdge.ok) { gFail = true; gFlexArenaTop = save; return; }
          if (mlEdge.autoFlag) {
            double targetX = box.cX + box.cW - ib.w - ib.mRight;
            if (targetX > ib.x) shiftBox(it, targetX - ib.x, 0);
          }
        }
        cursor = ib.x + ib.w + ib.mRight + gap;
      }

      // 交叉轴尺寸
      double crossH = 0;
      for (uint32_t q = start; q < end; q++) {
        const Box& ib = gBoxes[items[q]];
        double hh = ib.h + ib.mTop + ib.mBottom;
        if (hh > crossH) crossH = hh;
      }
      if (box.definiteH && box.cH > crossH) crossH = box.cH;

      // align-items / align-self：stretch
      for (uint32_t q = start; q < end; q++) {
        int32_t it = items[q];
        const AuroraFlexStyle* im = itemMetaOf(it, fm);
        uint8_t al = im->alignSelf != AURORA_FLEX_ALIGN_AUTO ? im->alignSelf : fm->align;
        bool autoHeight = !gBoxes[it].hasNode ||
                          gNodes[gBoxes[it].nodeId].height.kind == AURORA_LEN_AUTO;
        if (al == AURORA_FLEX_ALIGN_STRETCH && autoHeight) {
          Box& ib = gBoxes[it];
          double targetH = crossH - ib.mTop - ib.mBottom;
          double padV = padVOf(it, box.cW);
          if (gFail) { gFlexArenaTop = save; return; }
          if (targetH > ib.h) ib.h = targetH;
          ib.cH = maxZero(ib.h - padV);
        }
      }

      // 交叉轴对齐
      for (uint32_t q = start; q < end; q++) {
        int32_t it = items[q];
        const AuroraFlexStyle* im = itemMetaOf(it, fm);
        uint8_t al = im->alignSelf != AURORA_FLEX_ALIGN_AUTO ? im->alignSelf : fm->align;
        Box& ib = gBoxes[it];
        double targetY = y + ib.mTop;
        if (al == AURORA_FLEX_ALIGN_CENTER) {
          targetY = y + (crossH - (ib.h + ib.mTop + ib.mBottom)) / 2 + ib.mTop;
        } else if (al == AURORA_FLEX_ALIGN_END) {
          targetY = y + crossH - ib.h - ib.mBottom;
        }
        if (targetY != ib.y) shiftBox(it, 0, targetY - ib.y);
      }

      // 主轴对齐
      double totalWidth = 0;
      for (uint32_t q = start; q < end; q++) {
        const Box& ib = gBoxes[items[q]];
        totalWidth += ib.w + ib.mLeft + ib.mRight;
      }
      if (len > 1) totalWidth += gap * (double)(len - 1);
      double freeMain = box.cW - totalWidth;
      double offset = 0;
      double between = gap;
      if (freeMain > 0) {
        if (justify == AURORA_FLEX_JUSTIFY_CENTER) {
          offset = freeMain / 2;
        } else if (justify == AURORA_FLEX_JUSTIFY_END) {
          offset = freeMain;
        } else if (justify == AURORA_FLEX_JUSTIFY_SPACE_BETWEEN && len > 1) {
          between = gap + freeMain / (double)(len - 1);
        } else if (justify == AURORA_FLEX_JUSTIFY_SPACE_AROUND && len > 0) {
          double unit = freeMain / (double)len;
          offset = unit / 2;
          between = gap + unit;
        } else if (justify == AURORA_FLEX_JUSTIFY_SPACE_EVENLY && len > 0) {
          double unit = freeMain / (double)(len + 1);
          offset = unit;
          between = gap + unit;
        }
      }
      if (offset != 0 || between != gap) {
        double x = box.cX + offset;
        for (uint32_t q = start; q < end; q++) {
          int32_t it = items[q];
          Box& ib = gBoxes[it];
          double targetX = x + ib.mLeft;
          if (targetX != ib.x) shiftBox(it, targetX - ib.x, 0);
          x += ib.w + ib.mLeft + ib.mRight + between;
        }
      }

      // row-reverse：整行水平镜像
      if (isReverse) {
        double maxRight = box.cX;
        for (uint32_t q = start; q < end; q++) {
          const Box& ib = gBoxes[items[q]];
          double r = ib.x + ib.w + ib.mRight;
          if (r > maxRight) maxRight = r;
        }
        for (uint32_t q = start; q < end; q++) {
          int32_t it = items[q];
          Box& ib = gBoxes[it];
          double targetX = box.cX + (maxRight - box.cX) -
                           (ib.x + ib.w - box.cX) - ib.mRight;
          shiftBox(it, targetX - ib.x, 0);
        }
      }

      y += crossH + gap;
      start = end;
    }

    double bottom = y - (groupCount ? gap : 0);
    box.contentBottom = bottom > box.cY ? bottom : box.cY;
  } else {
    // column（与 JS 一致：交叉轴不做 align-items 处理）
    double y = box.cY;
    for (uint32_t i = 0; i < n; i++) {
      int32_t it = items[i];
      layoutBox(it, box.cX, y, box.cW, box.definiteH != 0, box.cH, -1.0, true, false);
      if (gFail) { gFlexArenaTop = save; return; }
      const Box& ib = gBoxes[it];
      y = ib.y + ib.h + ib.mBottom + gap;
    }

    double total = y - box.cY;
    if (n > 0) total -= gap;
    if (box.definiteH && justify != AURORA_FLEX_JUSTIFY_START) {
      double free = box.cH - total;
      if (free < 0) free = 0;
      double offset = 0;
      double between = gap;
      if (justify == AURORA_FLEX_JUSTIFY_CENTER) {
        offset = free / 2;
      } else if (justify == AURORA_FLEX_JUSTIFY_END) {
        offset = free;
      } else if (justify == AURORA_FLEX_JUSTIFY_SPACE_BETWEEN && n > 1) {
        between = gap + free / (double)(n - 1);
      } else if (justify == AURORA_FLEX_JUSTIFY_SPACE_AROUND && n > 0) {
        double unit = free / (double)n;
        offset = unit / 2;
        between = gap + unit;
      } else if (justify == AURORA_FLEX_JUSTIFY_SPACE_EVENLY && n > 0) {
        double unit = free / (double)(n + 1);
        offset = unit;
        between = gap + unit;
      }
      if (offset != 0 || between != gap) {
        double cursorY = box.cY + offset;
        for (uint32_t i = 0; i < n; i++) {
          int32_t it = items[i];
          Box& ib = gBoxes[it];
          double targetY = cursorY + ib.mTop;
          shiftBox(it, 0, targetY - ib.y);
          cursorY += ib.h + ib.mTop + ib.mBottom + between;
        }
      }
    }

    // column-reverse：整列垂直镜像
    if (isReverse) {
      double maxBottom = box.cY;
      for (uint32_t i = 0; i < n; i++) {
        const Box& ib = gBoxes[items[i]];
        double bt = ib.y + ib.h + ib.mBottom;
        if (bt > maxBottom) maxBottom = bt;
      }
      for (uint32_t i = 0; i < n; i++) {
        int32_t it = items[i];
        Box& ib = gBoxes[it];
        double targetY = box.cY + (maxBottom - box.cY) -
                         (ib.y + ib.h - box.cY) - ib.mBottom;
        shiftBox(it, 0, targetY - ib.y);
      }
    }

    double bottom = y - (n > 0 ? gap : 0);
    box.contentBottom = bottom > box.cY ? bottom : box.cY;
  }

  gFlexArenaTop = save;
}

/* ---------------- 支持性预检 ---------------- */

const uint16_t kBadFlags = AURORA_LT_FLAG_OUT_OF_FLOW | AURORA_LT_FLAG_FLOAT |
                           AURORA_LT_FLAG_REL_OFFSET | AURORA_LT_FLAG_ASPECT |
                           AURORA_LT_FLAG_PSEUDO;

bool checkBlockLike(int32_t idx);

// 行内流内的子盒：文本 / br / 行内元素 / 行内块（图片与表单控件暂不支持）
bool checkInlineChild(int32_t idx) {
  const Box& b = gBoxes[idx];
  if (b.type == BT_TEXT) {
    return b.hasNode && gNodes[b.nodeId].nodeKind == AURORA_LT_NODE_TEXT;
  }
  if (b.type == BT_BR) return true;
  if (b.type == BT_INLINE) {
    if (!b.hasNode) return false;
    const AuroraLtNode& n = gNodes[b.nodeId];
    if (n.nodeKind != AURORA_LT_NODE_ELEMENT) return false;
    if (hasFlag(n.flags, kBadFlags)) return false;
    for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
      if (!checkInlineChild(c)) return false;
    }
    return true;
  }
  if (b.type == BT_INLINE_BLOCK) return checkBlockLike(idx);
  return false;
}

// 承载行内内容的匿名行盒：必须有行内负载，且子盒都在支持范围内
bool checkAnon(int32_t idx) {
  const Box& b = gBoxes[idx];
  if (b.type != BT_ANON || b.hasNode) return false;
  if (!containerPayload(idx)) return false;
  for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    if (!checkInlineChild(c)) return false;
  }
  return true;
}

bool checkBlockLike(int32_t idx) {
  const Box& b = gBoxes[idx];
  if (b.type == BT_ANON) return checkAnon(idx);
  if (!b.hasNode) return false;
  bool allowed = b.type == BT_BLOCK || (gFlexEnabled && b.type == BT_FLEX) ||
                 (gInlineEnabled && (b.type == BT_INLINE || b.type == BT_INLINE_BLOCK));
  if (!allowed) return false;
  const AuroraLtNode& n = gNodes[b.nodeId];
  if (n.nodeKind != AURORA_LT_NODE_ELEMENT) return false;
  if (hasFlag(n.flags, kBadFlags)) return false;
  // 行内元素作为行内容器时，子盒是行内级；否则子盒是块级或匿名行盒
  if (b.type == BT_INLINE) {
    for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
      if (!checkInlineChild(c)) return false;
    }
    return true;
  }
  for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    if (!checkBlockLike(c)) return false;
  }
  return true;
}

bool checkTree(int32_t idx) {
  return checkBlockLike(idx);
}

/* ---------------- 输出 ---------------- */

uint32_t writeBoxes(int32_t idx, AuroraBox* out, uint32_t capacity, uint32_t& pos) {
  if (pos >= capacity) return 0;
  const Box& b = gBoxes[idx];
  AuroraBox& o = out[pos++];
  o.node = b.hasNode ? b.nodeId : NONE;
  o.x = (float)b.x;
  o.y = (float)b.y;
  o.width = (float)b.w;
  o.height = (float)b.h;
  o.contentX = (float)b.cX;
  o.contentY = (float)b.cY;
  o.contentWidth = (float)b.cW;
  o.contentHeight = (float)b.cH;
  o.scrollHeight = 0;
  for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    writeBoxes(c, out, capacity, pos);
  }
  return pos;
}

} // namespace

uint32_t runLayout(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity,
                   bool flexEnabled, bool inlineEnabled) {
  const uint8_t* in = (const uint8_t*)(uintptr_t)inputPtr;
  const AuroraLtHeader* h = (const AuroraLtHeader*)in;
  if (!in || !outBoxesPtr) return 0;
  if (h->nodeCount == 0 || h->nodeCount > MAX_NODES) return 0;
  if (h->nodeOff >= 0x10000000u) return 0;

  gFlexEnabled = flexEnabled;
  gFlexMeta = 0;
  gFlexMetaCount = 0;
  gViewportW = (double)h->viewportWidth;
  if (flexEnabled) {
    // flex 输入必须带 flex 样式表（header 保留位）
    if (h->reserved2 == 0 || h->reserved2 >= 0x10000000u) return 0;
    if (h->reserved3 < h->nodeCount) return 0;
    gFlexMeta = (const AuroraFlexStyle*)(in + h->reserved2);
    gFlexMetaCount = h->reserved3;
  }

  // 全量模式：行内数据表挂在 AuroraLtFullHeader 的扩展字段上
  gIn = in;
  gInlineEnabled = inlineEnabled;
  gFull = 0;
  if (inlineEnabled) {
    if (!flexEnabled) return 0;
    const AuroraLtFullHeader* fh = (const AuroraLtFullHeader*)in;
    if (fh->inlineTableCount > 0 && fh->inlineTableOff >= 0x10000000u) return 0;
    if (fh->textWidthCount > 0) {
      if (fh->textWidthOff >= 0x10000000u) return 0;
      if (fh->textWidthCount < h->nodeCount) return 0;
      gTextWidths = (const float*)(in + fh->textWidthOff);
      gTextWidthCount = fh->textWidthCount;
    } else {
      gTextWidths = 0;
      gTextWidthCount = 0;
    }
    gFull = fh;
  } else {
    gTextWidths = 0;
    gTextWidthCount = 0;
  }

  gNodes = (const AuroraLtNode*)(in + h->nodeOff);
  gNodeCount = h->nodeCount;
  gCount = 0;
  gFail = false;
  gFlexArenaTop = 0;

  uint32_t rootId = h->rootId;
  if (rootId >= gNodeCount) return 0;

  int32_t root = buildElement(rootId);
  if (root < 0 || gFail) return 0;
  if (!checkTree(root)) return 0;

  layoutBox(root, 0.0, 0.0, (double)h->viewportWidth, true, (double)h->viewportHeight,
            -1.0, false, false);
  if (gFail) return 0;

  uint32_t pos = 0;
  writeBoxes(root, (AuroraBox*)(uintptr_t)outBoxesPtr, outCapacity, pos);
  if (gFail) return 0;
  return pos;
}

uint32_t aurora_layout_tree(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity) {
  return runLayout(inputPtr, outBoxesPtr, outCapacity, false, false);
}

int aurora_layout_tree_ready(void) {
  // P2a 能力可用；默认渲染仍走 JS，仅用于对照验证
  return 1;
}

uint32_t aurora_layout_flex(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity) {
  return runLayout(inputPtr, outBoxesPtr, outCapacity, true, false);
}

int aurora_layout_flex_ready(void) {
  // P2c-1 能力可用；默认渲染仍走 JS，仅用于对照验证
  return 1;
}

uint32_t aurora_layout_full(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity) {
  return runLayout(inputPtr, outBoxesPtr, outCapacity, true, true);
}

int aurora_layout_full_ready(void) {
  // P2b 集成能力可用；默认渲染仍走 JS，仅用于对照验证
  return 1;
}
