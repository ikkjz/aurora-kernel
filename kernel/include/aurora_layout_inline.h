#ifndef AURORA_LAYOUT_INLINE_H
#define AURORA_LAYOUT_INLINE_H

#include <stdint.h>

// P2b：行内格式化 ABI（纯文本 / 基础行内容器）。
//
// 设计约束（与 P2a 一致）：
// 1. 只新增导出与结构，不改动既有 ABI（不升 AURORA_ABI_VERSION）；
// 2. 文本测量与断词仍留在 JS：JS 用 Canvas measureText 预量每个 item 的宽度，
//    C++ 只做「按宽度累加 + 换行判定 + 行高/基线/text-align」，避免在 wasm 内
//    重现字体测量差异；
// 3. C++ 无法处理（行内链、原子盒、省略号等）时由调用方自行回退，不进入本接口。
//
// 内存布局（相对 inputPtr）：
//   AuroraLtInlineHeader（36 字节）
//   AuroraLtInlineItem[itemCount]（28 字节/条，itemOff 指向这里）
//   uint16 textPool[textLength]（itemOff + itemCount*28，textOff 指向这里）
//
// 输出布局（相对 outPtr）：
//   AuroraLtInlineResultHeader（24 字节）
//   AuroraLtInlineLine[lineCount]（28 字节/条，lineOff 指向这里）
//   AuroraLtInlineFrag[fragCount]（36 字节/条，fragOff 指向这里）

#ifdef __cplusplus
extern "C" {
#endif

// item 类别
enum AuroraLtInlineKind {
  AURORA_LT_INLINE_WORD = 0,   // 普通词（含 CJK 单字）
  AURORA_LT_INLINE_SPACE = 1,  // 可折叠空白
  AURORA_LT_INLINE_BR = 2      // 强制换行（<br> 或 white-space 保留的换行）
};

// vertical-align 简化取值（只影响 sub/super 的基线偏移）
enum AuroraLtInlineVerticalAlign {
  AURORA_LT_VA_BASELINE = 0,
  AURORA_LT_VA_SUB = 1,
  AURORA_LT_VA_SUPER = 2
};

// text-align 取值
enum AuroraLtInlineTextAlign {
  AURORA_LT_TA_LEFT = 0,
  AURORA_LT_TA_CENTER = 1,
  AURORA_LT_TA_RIGHT = 2
};

// 行内容器标记
#define AURORA_LT_INLINE_FLAG_NOWRAP 0x0001u  // 容器 white-space:nowrap

// item 标记
#define AURORA_LT_INLINE_ITEM_NOWRAP 0x0001u  // 该 item 自身 white-space:nowrap

// 片段类别（输出）
enum AuroraLtInlineFragKind {
  AURORA_LT_FRAG_TEXT = 0,   // 词片段
  AURORA_LT_FRAG_SPACE = 1,  // 空白片段
  AURORA_LT_FRAG_BREAK = 2   // 换行片段（w=0）
};

#pragma pack(push, 4)
typedef struct AuroraLtInlineHeader {
  uint32_t boxNodeId;    // 行内容器对应的节点 id（诊断用，可为 0xFFFFFFFF）
  uint32_t itemCount;
  uint32_t itemOff;      // 相对 inputPtr
  uint32_t textOff;      // 相对 inputPtr
  uint32_t textLength;   // UTF-16 码元数量
  float contentX;
  float contentY;
  float contentW;
  uint16_t flags;        // AURORA_LT_INLINE_FLAG_*
  uint8_t textAlign;     // AuroraLtInlineTextAlign
  uint8_t reserved;
} AuroraLtInlineHeader;  // 36 字节

typedef struct AuroraLtInlineItem {
  uint32_t nodeId;         // 文本节点 id（0xFFFFFFFF 表示无）
  uint32_t textOffset;     // 相对 text 池的码元偏移
  uint32_t textLength;     // 码元数量
  uint8_t kind;            // AuroraLtInlineKind
  uint8_t verticalAlign;   // AuroraLtInlineVerticalAlign
  uint8_t flags;           // AURORA_LT_INLINE_ITEM_*
  uint8_t reserved;
  float width;             // 预量宽度（px）
  float lineHeight;        // 计算后的行高（px，已归一化）
  float fontSize;          // 字号（px）
} AuroraLtInlineItem;      // 28 字节

typedef struct AuroraLtInlineResultHeader {
  uint32_t lineCount;
  uint32_t lineOff;        // 相对 outPtr
  uint32_t fragCount;
  uint32_t fragOff;        // 相对 outPtr
  float contentBottom;     // 最后一行 bottom（无行时等于 contentY）
  uint32_t reserved;
} AuroraLtInlineResultHeader;  // 24 字节

typedef struct AuroraLtInlineLine {
  float top;
  float height;
  float ascent;
  float width;
  float baseline;
  uint32_t firstFrag;
  uint32_t fragCount;
} AuroraLtInlineLine;      // 28 字节

typedef struct AuroraLtInlineFrag {
  uint32_t nodeId;
  uint32_t textOffset;
  uint32_t textLength;
  uint8_t kind;            // AuroraLtInlineFragKind
  uint8_t verticalAlign;   // AuroraLtInlineVerticalAlign
  uint16_t reserved;
  float x;
  float y;                 // 绝对坐标（文本片段为 baseline + verticalAlign 偏移）
  float w;
  float ascent;
  float descent;
} AuroraLtInlineFrag;      // 36 字节

#pragma pack(pop)

// 行内布局入口：读取 AuroraLtInlineHeader + items + text 池，输出行盒与片段。
// 返回写入的字节数；返回 0 表示不支持或失败，调用方回退 JS。
uint32_t aurora_layout_inline(uint32_t inputPtr, uint32_t outPtr, uint32_t outCapacity);

// P2b 能力就绪标志：1 表示行内布局可用（默认仍由 JS 渲染）
int aurora_layout_inline_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_LAYOUT_INLINE_H
