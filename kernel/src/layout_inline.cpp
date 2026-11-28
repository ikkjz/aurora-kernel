#include "aurora_layout_inline.h"

// P2b：行内格式化的 C++ 实现。
//
// 语义逐条对齐 js/layout.js 的 layoutInline：
//   - 循环 items：br 强制换行、space 折叠为 pendingSpace、gap 直接占宽、
//     word/atomic 按预量宽度累加；
//   - 换行判定沿用 `lineX + spaceW + w > contentX + contentW + 0.5`，
//     并尊重容器 nowrap 与 item 自身 nowrap；
//   - finishLine：行高至少 1、baseline = top + ascent、sub/super 基线偏移、
//     原子盒的 middle/top/bottom/自有基线对齐、text-align 的 dx 平移；
//   - 行内元素背景/边框范围（ranges）按片段链累计；
//   - contentBottom = 最后一行 top + height；无行时等于 contentY。
//
// 省略号（text-overflow）依赖逐字测量，仍由 JS 处理：适配器遇到时返回 null 回退。

namespace {

const uint32_t NONE = 0xFFFFFFFFu;
const uint32_t MAX_ITEMS = 8192;
const uint32_t MAX_FRAGS = 16384;
const uint32_t MAX_RANGES = 16384;
const uint32_t MAX_LINE_INLINE = 1024;

struct Frag {
  uint32_t nodeId;
  uint32_t textOffset;
  uint32_t textLength;
  uint32_t itemIndex;
  uint32_t chainOff;
  uint32_t chainCount;
  uint8_t kind;          // AuroraLtInlineFragKind
  uint8_t va;            // AuroraLtInlineVerticalAlign
  float x, y, w;
  float ascent, descent;
  float fontSize;
  float height, marginTop, marginBottom, baselineFromTop;
  bool baselineValid;
};

struct Line {
  float top, height, ascent, width, baseline;
  uint32_t firstFrag, fragCount;
  uint32_t firstRange, rangeCount;
};

Frag gFrags[MAX_FRAGS];
Line gLines[MAX_FRAGS];
AuroraLtInlineRange gRanges[MAX_RANGES];

uint32_t gFragCount = 0;
uint32_t gLineCount = 0;
uint32_t gRangeCount = 0;

float gContentX = 0;
float gContentY = 0;
float gContentW = 0;
float gLineX = 0;
bool gNoWrap = false;
uint8_t gAlign = AURORA_LT_TA_LEFT;
bool gFail = false;

const uint32_t* gChain = 0;
uint32_t gChainCount = 0;
const AuroraLtInlineBox* gInlineBoxes = 0;
uint32_t gInlineBoxCount = 0;

struct CurLine {
  uint32_t firstFrag;
  uint32_t fragCount;
  float top, height, ascent;
};
CurLine gCur;

// 当前行的 ranges 累加器（按首次出现顺序）
uint32_t gLineRangeIds[MAX_LINE_INLINE];
float gLineRangeX1[MAX_LINE_INLINE];
float gLineRangeX2[MAX_LINE_INLINE];
uint32_t gLineRangeN = 0;

void startLine(float top) {
  gCur.firstFrag = gFragCount;
  gCur.fragCount = 0;
  gCur.top = top;
  gCur.height = 0;
  gCur.ascent = 0;
  gLineX = gContentX;
}

// 返回 false 表示片段表溢出
bool addFrag(uint32_t itemIndex, const AuroraLtInlineItem& it, uint8_t kind, uint8_t va,
             float x, float w, float ascent, float descent, float fontSize,
             float height, float mTop, float mBottom, float baseFromTop, bool baseValid) {
  if (gFragCount >= MAX_FRAGS) return false;
  Frag& f = gFrags[gFragCount++];
  f.nodeId = it.nodeId;
  f.textOffset = it.textOffset;
  f.textLength = it.textLength;
  f.itemIndex = itemIndex;
  f.chainOff = it.chainOff;
  f.chainCount = it.chainCount;
  f.kind = kind;
  f.va = va;
  f.x = x;
  f.y = 0;
  f.w = w;
  f.ascent = ascent;
  f.descent = descent;
  f.fontSize = fontSize;
  f.height = height;
  f.marginTop = mTop;
  f.marginBottom = mBottom;
  f.baselineFromTop = baseFromTop;
  f.baselineValid = baseValid;
  gCur.fragCount++;
  return true;
}

// 累计当前行上每个行内盒的横向范围
void accumulateRanges() {
  gLineRangeN = 0;
  for (uint32_t i = 0; i < gCur.fragCount; i++) {
    const Frag& f = gFrags[gCur.firstFrag + i];
    for (uint32_t k = 0; k < f.chainCount; k++) {
      uint32_t idx = f.chainOff + k;
      if (idx >= gChainCount) { gFail = true; return; }
      uint32_t id = gChain[idx];
      if (id >= gInlineBoxCount) { gFail = true; return; }
      float x1 = f.x;
      float x2 = f.x + f.w;
      uint32_t j = 0;
      for (; j < gLineRangeN; j++) {
        if (gLineRangeIds[j] == id) break;
      }
      if (j < gLineRangeN) {
        if (x1 < gLineRangeX1[j]) gLineRangeX1[j] = x1;
        if (x2 > gLineRangeX2[j]) gLineRangeX2[j] = x2;
      } else if (gLineRangeN < MAX_LINE_INLINE) {
        gLineRangeIds[gLineRangeN] = id;
        gLineRangeX1[gLineRangeN] = x1;
        gLineRangeX2[gLineRangeN] = x2;
        gLineRangeN++;
      } else {
        gFail = true;
        return;
      }
    }
  }
}

void finishLine() {
  if (gCur.fragCount == 0) return;
  if (gCur.height < 1.f) gCur.height = 1.f;
  const float width = gLineX - gContentX;
  const float baseline = gCur.top + gCur.ascent;

  // 依次定位片段：文本/空白/间隙用基线，原子盒按 vertical-align 对齐且可抬高行高
  for (uint32_t i = 0; i < gCur.fragCount; i++) {
    Frag& f = gFrags[gCur.firstFrag + i];
    if (f.kind == AURORA_LT_FRAG_TEXT || f.kind == AURORA_LT_FRAG_SPACE ||
        f.kind == AURORA_LT_FRAG_GAP) {
      float dy = 0;
      if (f.va == AURORA_LT_VA_SUB) dy = f.fontSize * 0.28f;
      else if (f.va == AURORA_LT_VA_SUPER) dy = -f.fontSize * 0.35f;
      f.y = baseline + dy;
    } else if (f.kind == AURORA_LT_FRAG_BREAK) {
      f.y = baseline;
    } else {
      if (f.va == AURORA_LT_VA_MIDDLE) f.y = gCur.top + (gCur.height - f.height) / 2;
      else if (f.va == AURORA_LT_VA_TOP) f.y = gCur.top;
      else if (f.va == AURORA_LT_VA_BOTTOM) f.y = gCur.top + gCur.height - f.height;
      else if (f.baselineValid) f.y = baseline - f.baselineFromTop;
      else f.y = baseline - f.height;
      float ext = f.height + f.marginTop + f.marginBottom;
      if (ext > gCur.height) gCur.height = ext;
    }
  }

  float dx = 0;
  const float extra = gContentW - width;
  if (gAlign == AURORA_LT_TA_CENTER) dx = extra / 2;
  else if (gAlign == AURORA_LT_TA_RIGHT) dx = extra;
  if (dx != 0) {
    for (uint32_t i = 0; i < gCur.fragCount; i++) {
      gFrags[gCur.firstFrag + i].x += dx;
    }
  }

  accumulateRanges();
  if (gFail) return;

  if (gLineCount >= MAX_FRAGS) { gFail = true; return; }
  const uint32_t firstRange = gRangeCount;
  for (uint32_t j = 0; j < gLineRangeN; j++) {
    if (gRangeCount >= MAX_RANGES) { gFail = true; return; }
    const AuroraLtInlineBox& ib = gInlineBoxes[gLineRangeIds[j]];
    AuroraLtInlineRange& r = gRanges[gRangeCount++];
    r.boxId = gLineRangeIds[j];
    r.x = gLineRangeX1[j];
    r.y = gCur.top - ib.paddingTop - ib.borderTop;
    float w = gLineRangeX2[j] - gLineRangeX1[j];
    if (w < 0) w = 0;
    r.w = w;
    r.h = gCur.height + ib.paddingTop + ib.paddingBottom + ib.borderTop + ib.borderBottom;
  }

  Line& L = gLines[gLineCount++];
  L.top = gCur.top;
  L.height = gCur.height;
  L.ascent = gCur.ascent;
  L.width = width;
  L.baseline = baseline;
  L.firstFrag = gCur.firstFrag;
  L.fragCount = gCur.fragCount;
  L.firstRange = firstRange;
  L.rangeCount = gLineRangeN;
}

// 结束当前行并开新行，返回 false 表示失败
bool wrapLine() {
  finishLine();                       // 先定稿，行高可能被抬到至少 1
  if (gFail) return false;
  const float top = gCur.top + gCur.height;
  startLine(top);
  return gLineCount < MAX_FRAGS;
}

// 追加 pendingSpace 对应的空白片段
bool addSpace(uint32_t itemIndex, const AuroraLtInlineItem& it) {
  const float lh = it.lineHeight;
  const float ascent = (lh - it.fontSize) / 2 + it.fontSize * 0.8f;
  if (!addFrag(itemIndex, it, AURORA_LT_FRAG_SPACE, it.verticalAlign,
               gLineX, it.width, ascent, lh - ascent, it.fontSize, 0, 0, 0, 0, false)) {
    return false;
  }
  if (ascent > gCur.ascent) gCur.ascent = ascent;
  if (lh > gCur.height) gCur.height = lh;
  gLineX += it.width;
  return true;
}

} // namespace

uint32_t aurora_layout_inline(uint32_t inputPtr, uint32_t outPtr, uint32_t outCapacity) {
  if (!inputPtr || !outPtr) return 0;
  const uint8_t* in = (const uint8_t*)(uintptr_t)inputPtr;
  const AuroraLtInlineHeader* h = (const AuroraLtInlineHeader*)in;
  if (h->itemCount > MAX_ITEMS) return 0;
  if (h->itemOff >= 0x10000000u || h->textOff >= 0x10000000u ||
      h->chainPoolOff >= 0x10000000u || h->inlineBoxOff >= 0x10000000u) return 0;
  if (h->inlineBoxCount > 4096) return 0;

  const AuroraLtInlineItem* items = (const AuroraLtInlineItem*)(in + h->itemOff);
  gChain = (const uint32_t*)(in + h->chainPoolOff);
  gChainCount = h->chainPoolCount;
  gInlineBoxes = (const AuroraLtInlineBox*)(in + h->inlineBoxOff);
  gInlineBoxCount = h->inlineBoxCount;

  gFragCount = 0;
  gLineCount = 0;
  gRangeCount = 0;
  gFail = false;
  gContentX = h->contentX;
  gContentY = h->contentY;
  gContentW = h->contentW;
  gNoWrap = (h->flags & AURORA_LT_INLINE_FLAG_NOWRAP) != 0;
  gAlign = h->textAlign;

  startLine(gContentY);

  int32_t pendingSpace = -1;
  for (uint32_t i = 0; i < h->itemCount; i++) {
    const AuroraLtInlineItem& it = items[i];

    if (it.kind == AURORA_LT_INLINE_BR) {
      const float lh = it.lineHeight > 0 ? it.lineHeight : 16.f;
      const float ascent = lh * 0.8f;
      if (!addFrag(i, it, AURORA_LT_FRAG_BREAK, AURORA_LT_VA_BASELINE,
                   gLineX, 0, ascent, lh * 0.2f, 0, 0, 0, 0, 0, false)) return 0;
      if (ascent > gCur.ascent) gCur.ascent = ascent;
      if (lh > gCur.height) gCur.height = lh;
      finishLine();
      if (gFail) return 0;
      startLine(gCur.top + gCur.height);
      pendingSpace = -1;
      continue;
    }

    if (it.kind == AURORA_LT_INLINE_SPACE) {
      if (gCur.fragCount == 0) continue;   // 行首空白被丢弃
      pendingSpace = (int32_t)i;
      continue;
    }

    if (it.kind == AURORA_LT_INLINE_GAP) {
      if (!addFrag(i, it, AURORA_LT_FRAG_GAP, it.verticalAlign,
                   gLineX, it.width, 0, 0, it.fontSize, 0, 0, 0, 0, false)) return 0;
      gLineX += it.width;
      continue;
    }

    if (it.kind == AURORA_LT_INLINE_ATOMIC) {
      const float spaceW = pendingSpace >= 0 ? items[pendingSpace].width : 0.f;
      if (!gNoWrap && (it.flags & AURORA_LT_INLINE_ITEM_NOWRAP) == 0 &&
          gCur.fragCount > 0 && gContentW > 0 &&
          gLineX + spaceW + it.width > gContentX + gContentW + 0.5f) {
        if (!wrapLine()) return 0;
        pendingSpace = -1;
      }
      if (pendingSpace >= 0 && gCur.fragCount > 0) {
        if (!addSpace((uint32_t)pendingSpace, items[pendingSpace])) return 0;
      }
      pendingSpace = -1;
      if (!addFrag(i, it, AURORA_LT_FRAG_ATOMIC, it.verticalAlign,
                   gLineX, it.width, it.height, 0, 0,
                   it.height, it.marginTop, it.marginBottom, it.baselineFromTop,
                   (it.flags & AURORA_LT_INLINE_ITEM_BASELINE) != 0)) return 0;
      if (it.height > gCur.ascent) gCur.ascent = it.height;
      if (it.height > gCur.height) gCur.height = it.height;
      gLineX += it.width;
      continue;
    }

    // word
    const float spaceW = pendingSpace >= 0 ? items[pendingSpace].width : 0.f;
    if (!gNoWrap && (it.flags & AURORA_LT_INLINE_ITEM_NOWRAP) == 0 &&
        gCur.fragCount > 0 && gContentW > 0 &&
        gLineX + spaceW + it.width > gContentX + gContentW + 0.5f) {
      if (!wrapLine()) return 0;
      pendingSpace = -1;
    }
    if (pendingSpace >= 0 && gCur.fragCount > 0) {
      if (!addSpace((uint32_t)pendingSpace, items[pendingSpace])) return 0;
    }
    pendingSpace = -1;

    const float lh = it.lineHeight;
    const float ascent = (lh - it.fontSize) / 2 + it.fontSize * 0.8f;
    const float descent = lh - ascent;
    if (!addFrag(i, it, AURORA_LT_FRAG_TEXT, it.verticalAlign,
                 gLineX, it.width, ascent, descent, it.fontSize, 0, 0, 0, 0, false)) {
      return 0;
    }
    if (ascent > gCur.ascent) gCur.ascent = ascent;
    if (ascent + descent > gCur.height) gCur.height = ascent + descent;
    gLineX += it.width;
  }

  if (gCur.fragCount) finishLine();
  if (gFail) return 0;

  float bottom = gContentY;
  for (uint32_t i = 0; i < gLineCount; i++) {
    bottom = gLines[i].top + gLines[i].height;
  }

  const uint32_t lineOff = (uint32_t)sizeof(AuroraLtInlineResultHeader);
  const uint32_t fragOff = lineOff + gLineCount * (uint32_t)sizeof(AuroraLtInlineLine);
  const uint32_t rangeOff = fragOff + gFragCount * (uint32_t)sizeof(AuroraLtInlineFrag);
  const uint32_t need = rangeOff + gRangeCount * (uint32_t)sizeof(AuroraLtInlineRange);
  if (need > outCapacity) return 0;

  uint8_t* out = (uint8_t*)(uintptr_t)outPtr;
  AuroraLtInlineResultHeader* rh = (AuroraLtInlineResultHeader*)out;
  rh->lineCount = gLineCount;
  rh->lineOff = lineOff;
  rh->fragCount = gFragCount;
  rh->fragOff = fragOff;
  rh->contentBottom = bottom;
  rh->reserved = 0;
  rh->rangeCount = gRangeCount;
  rh->rangeOff = rangeOff;
  rh->reserved2 = 0;
  rh->reserved3 = 0;

  AuroraLtInlineLine* ol = (AuroraLtInlineLine*)(out + lineOff);
  for (uint32_t i = 0; i < gLineCount; i++) {
    ol[i].top = gLines[i].top;
    ol[i].height = gLines[i].height;
    ol[i].ascent = gLines[i].ascent;
    ol[i].width = gLines[i].width;
    ol[i].baseline = gLines[i].baseline;
    ol[i].firstFrag = gLines[i].firstFrag;
    ol[i].fragCount = gLines[i].fragCount;
    ol[i].firstRange = gLines[i].firstRange;
    ol[i].rangeCount = gLines[i].rangeCount;
  }

  AuroraLtInlineFrag* of = (AuroraLtInlineFrag*)(out + fragOff);
  for (uint32_t i = 0; i < gFragCount; i++) {
    const Frag& f = gFrags[i];
    of[i].nodeId = f.nodeId;
    of[i].textOffset = f.textOffset;
    of[i].textLength = f.textLength;
    of[i].itemIndex = f.itemIndex;
    of[i].kind = f.kind;
    of[i].verticalAlign = f.va;
    of[i].reserved = 0;
    of[i].x = f.x;
    of[i].y = f.y;
    of[i].w = f.w;
    of[i].ascent = f.ascent;
    of[i].descent = f.descent;
  }

  AuroraLtInlineRange* orr = (AuroraLtInlineRange*)(out + rangeOff);
  for (uint32_t i = 0; i < gRangeCount; i++) {
    orr[i].boxId = gRanges[i].boxId;
    orr[i].x = gRanges[i].x;
    orr[i].y = gRanges[i].y;
    orr[i].w = gRanges[i].w;
    orr[i].h = gRanges[i].h;
  }

  return need;
}

int aurora_layout_inline_ready(void) {
  // P2b-2a 行内布局可用；默认渲染仍走 JS，仅用于对照验证
  return 1;
}
