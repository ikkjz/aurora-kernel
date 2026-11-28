#ifndef AURORA_LAYOUT_INLINE_H
#define AURORA_LAYOUT_INLINE_H

#include <stdint.h>

// P2b：行内格式化 ABI（P2b-1 纯文本 → P2b-2a 间隙/原子盒/行内链）。
//
// 设计约束（与 P2a 一致）：
// 1. 不改动既有稳定 ABI（css / selector / layout_tree）；本头文件属 P2b 实验桥，
//    尚未对外发布，P2b-1 与 P2b-2a 由 JS 与 wasm 同构建产物同步升级；
// 2. 文本测量与断词仍留在 JS：JS 用 Canvas measureText 预量每个 item 的宽度，
//    C++ 只做「按宽度累加 + 换行判定 + 行高/基线/text-align」；
// 3. C++ 无法处理（省略号等）时由调用方返回 null 回退 JS。
//
// 内存布局（相对 inputPtr）：
//   AuroraLtInlineHeader（52 字节）
//   AuroraLtInlineItem[itemCount]（52 字节/条，itemOff 指向这里）
//   uint16 textPool[textLength]（textOff 指向这里）
//   uint32 chainPool[chainPoolCount]（chainPoolOff 指向这里，行内链的盒 id）
//   AuroraLtInlineBox[inlineBoxCount]（inlineBoxOff 指向这里，ranges 用内边距/边框）
//
// 输出布局（相对 outPtr）：
//   AuroraLtInlineResultHeader（40 字节）
//   AuroraLtInlineLine[lineCount]（36 字节/条，lineOff 指向这里）
//   AuroraLtInlineFrag[fragCount]（40 字节/条，fragOff 指向这里）
//   AuroraLtInlineRange[rangeCount]（20 字节/条，rangeOff 指向这里）

#ifdef __cplusplus
extern "C" {
#endif

// item 类别
enum AuroraLtInlineKind {
  AURORA_LT_INLINE_WORD = 0,    // 普通词（含 CJK 单字）
  AURORA_LT_INLINE_SPACE = 1,   // 可折叠空白
  AURORA_LT_INLINE_BR = 2,      // 强制换行（<br> 或 white-space 保留的换行）
  AURORA_LT_INLINE_GAP = 3,     // 行内元素左右 padding/border/margin 间隙
  AURORA_LT_INLINE_ATOMIC = 4   // 原子盒（inline-block / image / control / 块级降级）
};

// vertical-align 简化取值
enum AuroraLtInlineVerticalAlign {
  AURORA_LT_VA_BASELINE = 0,
  AURORA_LT_VA_SUB = 1,
  AURORA_LT_VA_SUPER = 2,
  AURORA_LT_VA_MIDDLE = 3,     // 原子盒：middle
  AURORA_LT_VA_TOP = 4,        // 原子盒：top / text-top
  AURORA_LT_VA_BOTTOM = 5      // 原子盒：bottom / text-bottom
};

// text-align 取值
enum AuroraLtInlineTextAlign {
  AURORA_LT_TA_LEFT = 0,
  AURORA_LT_TA_CENTER = 1,
  AURORA_LT_TA_RIGHT = 2
};

// 行内容器标记
#define AURORA_LT_INLINE_FLAG_NOWRAP 0x0001u  // 容器 white-space:nowrap

// 省略号标记（ellipsisFlags）
#define AURORA_LT_INLINE_ELLIPSIS 0x0001u     // 启用 text-overflow:ellipsis 截断

// item 标记
#define AURORA_LT_INLINE_ITEM_NOWRAP   0x0001u  // 该 item 自身 white-space:nowrap
#define AURORA_LT_INLINE_ITEM_BASELINE 0x0002u  // 原子盒带有效 baselineFromTop

// 片段类别（输出）
enum AuroraLtInlineFragKind {
  AURORA_LT_FRAG_TEXT = 0,    // 词片段
  AURORA_LT_FRAG_SPACE = 1,   // 空白片段
  AURORA_LT_FRAG_BREAK = 2,   // 换行片段（w=0）
  AURORA_LT_FRAG_GAP = 3,     // 行内元素间隙片段
  AURORA_LT_FRAG_ATOMIC = 4   // 原子盒片段
};

#pragma pack(push, 4)
typedef struct AuroraLtInlineHeader {
  uint32_t boxNodeId;      // 行内容器对应的节点 id（诊断用，可为 0xFFFFFFFF）
  uint32_t itemCount;
  uint32_t itemOff;        // 相对 inputPtr
  uint32_t textOff;        // 相对 inputPtr
  uint32_t textLength;     // UTF-16 码元数量
  float contentX;
  float contentY;
  float contentW;
  uint16_t flags;          // AURORA_LT_INLINE_FLAG_*
  uint8_t textAlign;       // AuroraLtInlineTextAlign
  uint8_t reserved;
  uint32_t chainPoolOff;   // 相对 inputPtr
  uint32_t chainPoolCount;
  uint32_t inlineBoxOff;   // 相对 inputPtr
  uint32_t inlineBoxCount;
  uint32_t ellipsisFlags;  // AURORA_LT_INLINE_ELLIPSIS
  float ellipsisWidth;     // 「…」预量宽度
  uint32_t charWidthOff;   // 逐码元宽度表（float[textLength]），相对 inputPtr
  float boxFontSize;       // 缺省省略号样式（剪辑盒）字号
  float boxLineHeight;     // 缺省省略号样式行高
  uint32_t boxVerticalAlign; // 缺省省略号样式 vertical-align
  uint32_t ellipsisTextOff;  // 「…」在 text 池中的码元偏移
} AuroraLtInlineHeader;    // 80 字节

typedef struct AuroraLtInlineItem {
  uint32_t nodeId;         // 文本节点 id（0xFFFFFFFF 表示无）
  uint32_t textOffset;     // 相对 text 池的码元偏移
  uint32_t textLength;     // 码元数量
  uint8_t kind;            // AuroraLtInlineKind
  uint8_t verticalAlign;   // AuroraLtInlineVerticalAlign
  uint8_t flags;           // AURORA_LT_INLINE_ITEM_*
  uint8_t reserved;
  float width;             // 预量宽度（px）；原子盒为盒宽
  float lineHeight;        // 计算后的行高（px；原子盒为 0）
  float fontSize;          // 字号（px；原子盒为 0）
  float height;            // 原子盒高度（非原子盒为 0）
  float marginTop;         // 原子盒上外边距
  float marginBottom;      // 原子盒下外边距
  float baselineFromTop;   // 原子盒自有基线（相对盒顶）
  uint32_t chainOff;       // 相对 chain 池的偏移
  uint32_t chainCount;     // 链上行内盒数量
} AuroraLtInlineItem;      // 52 字节

// 行内盒（ranges 计算所需的内边距 / 边框上下边）
typedef struct AuroraLtInlineBox {
  float paddingTop;
  float paddingBottom;
  float borderTop;
  float borderBottom;
} AuroraLtInlineBox;       // 16 字节

typedef struct AuroraLtInlineResultHeader {
  uint32_t lineCount;
  uint32_t lineOff;        // 相对 outPtr
  uint32_t fragCount;
  uint32_t fragOff;        // 相对 outPtr
  float contentBottom;     // 最后一行 bottom（无行时等于 contentY）
  uint32_t reserved;
  uint32_t rangeCount;
  uint32_t rangeOff;       // 相对 outPtr
  uint32_t reserved2;
  uint32_t reserved3;
} AuroraLtInlineResultHeader;  // 40 字节

typedef struct AuroraLtInlineLine {
  float top;
  float height;
  float ascent;
  float width;
  float baseline;
  uint32_t firstFrag;
  uint32_t fragCount;
  uint32_t firstRange;
  uint32_t rangeCount;
} AuroraLtInlineLine;      // 36 字节

typedef struct AuroraLtInlineFrag {
  uint32_t nodeId;
  uint32_t textOffset;
  uint32_t textLength;
  uint32_t itemIndex;      // 回指输入 item，便于 JS 取链/原子盒
  uint8_t kind;            // AuroraLtInlineFragKind
  uint8_t verticalAlign;   // AuroraLtInlineVerticalAlign
  uint16_t reserved;
  float x;
  float y;                 // 绝对坐标（文本/间隙为 baseline + verticalAlign 偏移）
  float w;
  float ascent;
  float descent;
} AuroraLtInlineFrag;      // 40 字节

// 行内元素背景 / 边框范围（与 JS line.ranges 对应）
typedef struct AuroraLtInlineRange {
  uint32_t boxId;          // 行内盒在 inlineBox 表中的下标
  float x;
  float y;
  float w;
  float h;
} AuroraLtInlineRange;     // 20 字节

#pragma pack(pop)

// 行内布局入口：读取 header + items + text 池 + chain 池 + 行内盒表，
// 输出行盒、片段与 ranges。返回写入的字节数；0 表示不支持或失败，调用方回退 JS。
uint32_t aurora_layout_inline(uint32_t inputPtr, uint32_t outPtr, uint32_t outCapacity);

// P2b 能力就绪标志：1 表示行内布局可用（默认仍由 JS 渲染）
int aurora_layout_inline_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_LAYOUT_INLINE_H
