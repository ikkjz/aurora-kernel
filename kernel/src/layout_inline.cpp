#include "aurora_layout_inline.h"

// P2b：行内格式化（纯文本）的 C++ 实现。
//
// 语义逐条对齐 js/layout.js 的 layoutInline：
//   - 循环 items：br 强制换行、space 折叠为 pendingSpace、word 按预量宽度累加；
//   - 换行判定沿用 `lineX + spaceW + w > contentX + contentW + 0.5`，
//     并尊重容器 nowrap 与 item 自身 nowrap；
//   - finishLine：行高至少 1、baseline = top + ascent、sub/super 基线偏移、
//     text-align 的 dx 平移；
//   - contentBottom = 最后一行 top + height；无行时等于 contentY。
//
// 本阶段只接受纯文本 item（word/space/br），不支持行内链与原子盒；
// 这些场景由 JS 适配器判定后自行回退，不会调用到这里。

namespace {

const uint32_t NONE = 0xFFFFFFFFu;
const uint32_t MAX_ITEMS = 16384;
const uint32_t MAX_FRAGS = 65536;

struct Frag {
  uint32_t nodeId;
  uint32_t textOffset;
  uint32_t textLength;
  uint8_t kind;          // AuroraLtInlineFragKind
  uint8_t verticalAlign;
  float x, y, w;
  float ascent, descent;
  float fontSize;
};

struct Line {
  float top, height, ascent, width, baseline;
  uint32_t firstFrag, fragCount;
};

Frag gFrags[MAX_FRAGS];
Line gLines[MAX_FRAGS];
uint32_t gFragCount = 0;
uint32_t gLineCount = 0;

float gContentX = 0;
float gContentY = 0;
float gContentW = 0;
float gLineX = 0;
bool gNoWrap = false;
uint8_t gAlign = AURORA_LT_TA_LEFT;

struct CurLine {
  uint32_t firstFrag;
  uint32_t fragCount;
  float top, height, ascent;
};
CurLine gCur;

void startLine(float top) {
  gCur.firstFrag = gFragCount;
  gCur.fragCount = 0;
  gCur.top = top;
  gCur.height = 0;
  gCur.ascent = 0;
  gLineX = gContentX;
}

// 返回 false 表示片段表溢出，整体失败
bool addFrag(uint32_t nodeId, uint32_t textOffset, uint32_t textLength,
             uint8_t kind, uint8_t va, float x, float w,
             float ascent, float descent, float fontSize) {
  if (gFragCount >= MAX_FRAGS) return false;
  Frag& f = gFrags[gFragCount++];
  f.nodeId = nodeId;
  f.textOffset = textOffset;
  f.textLength = textLength;
  f.kind = kind;
  f.verticalAlign = va;
  f.x = x;
  f.y = 0;
  f.w = w;
  f.ascent = ascent;
  f.descent = descent;
  f.fontSize = fontSize;
  gCur.fragCount++;
  return true;
}

void finishLine() {
  if (gCur.fragCount == 0) return;
  if (gCur.height < 1.f) gCur.height = 1.f;
  const float width = gLineX - gContentX;
  const float baseline = gCur.top + gCur.ascent;

  for (uint32_t i = 0; i < gCur.fragCount; i++) {
    Frag& f = gFrags[gCur.firstFrag + i];
    if (f.kind == AURORA_LT_FRAG_TEXT || f.kind == AURORA_LT_FRAG_SPACE) {
      float dy = 0;
      if (f.verticalAlign == AURORA_LT_VA_SUB) dy = f.fontSize * 0.28f;
      else if (f.verticalAlign == AURORA_LT_VA_SUPER) dy = -f.fontSize * 0.35f;
      f.y = baseline + dy;
    } else {
      f.y = baseline;   // 换行片段贴在基线上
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

  if (gLineCount >= MAX_FRAGS) return;
  Line& L = gLines[gLineCount++];
  L.top = gCur.top;
  L.height = gCur.height;
  L.ascent = gCur.ascent;
  L.width = width;
  L.baseline = baseline;
  L.firstFrag = gCur.firstFrag;
  L.fragCount = gCur.fragCount;
}

// 结束当前行并开新行，返回 false 表示行表溢出
bool wrapLine() {
  finishLine();                       // 先定稿，行高可能被抬到至少 1
  const float top = gCur.top + gCur.height;
  startLine(top);
  return gLineCount < MAX_FRAGS;
}

// 追加 pendingSpace 对应的空白片段
bool addSpace(const AuroraLtInlineItem& it) {
  const float lh = it.lineHeight;
  const float ascent = (lh - it.fontSize) / 2 + it.fontSize * 0.8f;
  if (!addFrag(it.nodeId, it.textOffset, it.textLength, AURORA_LT_FRAG_SPACE,
               it.verticalAlign, gLineX, it.width, ascent, lh - ascent, it.fontSize)) {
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
  if (h->itemOff >= 0x10000000u || h->textOff >= 0x10000000u) return 0;

  const AuroraLtInlineItem* items =
      (const AuroraLtInlineItem*)(in + h->itemOff);

  gFragCount = 0;
  gLineCount = 0;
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
      if (!addFrag(NONE, 0, 0, AURORA_LT_FRAG_BREAK, AURORA_LT_VA_BASELINE,
                   gLineX, 0, ascent, lh * 0.2f, 0)) return 0;
      if (ascent > gCur.ascent) gCur.ascent = ascent;
      if (lh > gCur.height) gCur.height = lh;
      // 先定稿拿到最终行高，再开新行（与 JS 的 prev.top + prev.height 一致）
      finishLine();
      startLine(gCur.top + gCur.height);
      pendingSpace = -1;
      continue;
    }

    if (it.kind == AURORA_LT_INLINE_SPACE) {
      // 行首空白被丢弃
      if (gCur.fragCount == 0) continue;
      pendingSpace = (int32_t)i;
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
      if (!addSpace(items[pendingSpace])) return 0;
    }
    pendingSpace = -1;

    const float lh = it.lineHeight;
    const float ascent = (lh - it.fontSize) / 2 + it.fontSize * 0.8f;
    const float descent = lh - ascent;
    if (!addFrag(it.nodeId, it.textOffset, it.textLength, AURORA_LT_FRAG_TEXT,
                 it.verticalAlign, gLineX, it.width, ascent, descent, it.fontSize)) {
      return 0;
    }
    if (ascent > gCur.ascent) gCur.ascent = ascent;
    if (ascent + descent > gCur.height) gCur.height = ascent + descent;
    gLineX += it.width;
  }

  if (gCur.fragCount) finishLine();

  // 汇总 contentBottom：无行时等于 contentY
  float bottom = gContentY;
  for (uint32_t i = 0; i < gLineCount; i++) {
    bottom = gLines[i].top + gLines[i].height;
  }

  // 输出：结果头 + 行盒 + 片段
  const uint32_t lineOff = (uint32_t)sizeof(AuroraLtInlineResultHeader);
  const uint32_t fragOff = lineOff + gLineCount * (uint32_t)sizeof(AuroraLtInlineLine);
  const uint32_t need = fragOff + gFragCount * (uint32_t)sizeof(AuroraLtInlineFrag);
  if (need > outCapacity) return 0;

  uint8_t* out = (uint8_t*)(uintptr_t)outPtr;
  AuroraLtInlineResultHeader* rh = (AuroraLtInlineResultHeader*)out;
  rh->lineCount = gLineCount;
  rh->lineOff = lineOff;
  rh->fragCount = gFragCount;
  rh->fragOff = fragOff;
  rh->contentBottom = bottom;
  rh->reserved = 0;

  AuroraLtInlineLine* ol = (AuroraLtInlineLine*)(out + lineOff);
  for (uint32_t i = 0; i < gLineCount; i++) {
    ol[i].top = gLines[i].top;
    ol[i].height = gLines[i].height;
    ol[i].ascent = gLines[i].ascent;
    ol[i].width = gLines[i].width;
    ol[i].baseline = gLines[i].baseline;
    ol[i].firstFrag = gLines[i].firstFrag;
    ol[i].fragCount = gLines[i].fragCount;
  }

  AuroraLtInlineFrag* of = (AuroraLtInlineFrag*)(out + fragOff);
  for (uint32_t i = 0; i < gFragCount; i++) {
    const Frag& f = gFrags[i];
    of[i].nodeId = f.nodeId;
    of[i].textOffset = f.textOffset;
    of[i].textLength = f.textLength;
    of[i].kind = f.kind;
    of[i].verticalAlign = f.verticalAlign;
    of[i].reserved = 0;
    of[i].x = f.x;
    of[i].y = f.y;
    of[i].w = f.w;
    of[i].ascent = f.ascent;
    of[i].descent = f.descent;
  }

  return need;
}

int aurora_layout_inline_ready(void) {
  // P2b-1 纯文本行内布局可用；默认渲染仍走 JS，仅用于对照验证
  return 1;
}
