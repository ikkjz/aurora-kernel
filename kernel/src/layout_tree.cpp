#include "aurora_layout_tree.h"
#include "aurora_kernel.h"

// P2a：盒树构建 + 块级流式布局的 C++ 实现。
//
// 语义逐条对齐 js/layout.js：
//   - createBoxForElement / buildChildren 的盒树规则（含匿名行盒、display:contents 提升、
//     display:none 跳过、空白匿名块清理）；
//   - layoutBlockLike / layoutBlockChildren 的块级几何计算（box-sizing、min/max、
//     width/height auto、margin auto 居中、百分比基准）。
//
// 本阶段不支持的场景统一返回 0 由 JS 回退：
//   - 行内盒与文本测量（P2b）、flex/grid/table（P2c）；
//   - 浮动、绝对/固定定位、relative 偏移、aspect-ratio、伪元素。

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
  double contentBottom;
};

Box gBoxes[MAX_BOXES];
uint32_t gCount = 0;
const AuroraLtNode* gNodes = 0;
uint32_t gNodeCount = 0;
bool gFail = false;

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
  b.contentBottom = 0;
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
  uint16_t d = gNodes[b.nodeId].display;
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

void filterAnonymous(uint32_t parent) {
  int32_t newFirst = -1;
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

void addNode(int32_t boxIdx, uint32_t nodeId, bool wrap, bool skipText, int32_t& run) {
  const AuroraLtNode& cn = gNodes[nodeId];

  if (cn.nodeKind == AURORA_LT_NODE_TEXT) {
    if (skipText) return;
    if (hasFlag(cn.flags, AURORA_LT_FLAG_EMPTY_TEXT)) return;
    // flex 容器中的纯空白文本不生成 flex 项（与 JS 一致）
    if (gBoxes[boxIdx].type == BT_FLEX && !hasFlag(cn.flags, AURORA_LT_FLAG_NONSPACE)) return;
    // 含非空白字符的文本需要行内布局（P2b），本阶段整体回退
    if (hasFlag(cn.flags, AURORA_LT_FLAG_NONSPACE)) gFail = true;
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

void layoutBox(int32_t idx, double cbx, double cby, double cbw, bool hasCbH, double cbh);

void layoutBlockLike(int32_t idx, double cbx, double cby, double cbw, bool hasCbH, double cbh) {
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
  if (n.width.kind == AURORA_LEN_PX || n.width.kind == AURORA_LEN_PERCENT) {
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
    contentW = cbw - ml0 - mr0 - padH - borH;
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
  if (mL.autoFlag && mR.autoFlag) {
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

  // 块级子布局（P2a 只处理 BT_BLOCK 子树）
  double y = box.cY;
  double bottom = y;
  for (int32_t c = box.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    Box& child = gBoxes[c];
    if (child.type != BT_BLOCK) { gFail = true; return; }
    layoutBox(c, box.cX, y, box.cW, definite, contentH);
    double mb = child.mBottom;
    double childBottom = child.y + child.h + mb;
    if (childBottom > bottom) bottom = childBottom;
    y = childBottom;
  }
  box.contentBottom = bottom > box.cY ? bottom : box.cY;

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

void layoutBox(int32_t idx, double cbx, double cby, double cbw, bool hasCbH, double cbh) {
  Box& box = gBoxes[idx];
  if (box.type != BT_BLOCK) { gFail = true; return; }
  layoutBlockLike(idx, cbx, cby, cbw, hasCbH, cbh);
}

/* ---------------- 支持性预检 ---------------- */

bool checkTree(int32_t idx) {
  const Box& b = gBoxes[idx];
  if (!b.hasNode) return false;
  if (b.type != BT_BLOCK) return false;
  const AuroraLtNode& n = gNodes[b.nodeId];
  if (n.nodeKind != AURORA_LT_NODE_ELEMENT) return false;
  const uint16_t bad = AURORA_LT_FLAG_OUT_OF_FLOW | AURORA_LT_FLAG_FLOAT |
                       AURORA_LT_FLAG_REL_OFFSET | AURORA_LT_FLAG_ASPECT |
                       AURORA_LT_FLAG_PSEUDO | AURORA_LT_FLAG_NONSPACE;
  if (hasFlag(n.flags, bad)) return false;
  for (int32_t c = b.firstChild; c >= 0; c = gBoxes[c].nextSibling) {
    if (!checkTree(c)) return false;
  }
  return true;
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

uint32_t aurora_layout_tree(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity) {
  const uint8_t* in = (const uint8_t*)(uintptr_t)inputPtr;
  const AuroraLtHeader* h = (const AuroraLtHeader*)in;
  if (!in || !outBoxesPtr) return 0;
  if (h->nodeCount == 0 || h->nodeCount > MAX_NODES) return 0;
  if (h->nodeOff >= 0x10000000u) return 0;

  gNodes = (const AuroraLtNode*)(in + h->nodeOff);
  gNodeCount = h->nodeCount;
  gCount = 0;
  gFail = false;

  uint32_t rootId = h->rootId;
  if (rootId >= gNodeCount) return 0;

  int32_t root = buildElement(rootId);
  if (root < 0 || gFail) return 0;
  if (!checkTree(root)) return 0;

  layoutBox(root, 0.0, 0.0, (double)h->viewportWidth, true, (double)h->viewportHeight);
  if (gFail) return 0;

  uint32_t pos = 0;
  writeBoxes(root, (AuroraBox*)(uintptr_t)outBoxesPtr, outCapacity, pos);
  if (gFail) return 0;
  return pos;
}

int aurora_layout_tree_ready(void) {
  // P2a 能力可用；默认渲染仍走 JS，仅用于对照验证
  return 1;
}
