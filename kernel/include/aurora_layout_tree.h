#ifndef AURORA_LAYOUT_TREE_H
#define AURORA_LAYOUT_TREE_H

#include <stdint.h>

// P2a：盒树 + 块级流式布局 ABI。
//
// 设计约束：
// 1. 只新增导出与结构，不改动既有 ABI（不升 AURORA_ABI_VERSION）；
// 2. JS 侧把「已计算的样式」转成定长记录（长度已归一化为 px / 百分比 / auto），
//    C++ 只做盒树构建与几何计算，不做级联、不做文本测量；
// 3. C++ 无法完整正确处理（行内、flex/grid/table、浮动、绝对定位偏移、
//    aspect-ratio、伪元素、含非空白文本等）时直接返回 0，调用方回退 JS。
//
// 内存布局（相对 inputPtr）：
//   AuroraLtHeader（32 字节）
//   AuroraLtNode[nodeCount]（148 字节/条，nodeOff 指向这里）

#ifdef __cplusplus
extern "C" {
#endif

// ---- 长度编码 ----
// AUTO：width/height 的 auto、margin 的 auto、max-* 的 none
// ZERO：显式 0 或空值，按 0 处理（与 JS edgeValue 的默认值一致）
// PX / PERCENT：可解析长度；百分比在布局时按包含块解析
// UNSUPPORTED：calc()/min()/max()/fit-content 等，触发整体回退
enum AuroraLengthKind {
  AURORA_LEN_AUTO = 0,
  AURORA_LEN_PX = 1,
  AURORA_LEN_PERCENT = 2,
  AURORA_LEN_UNSUPPORTED = 3,
  AURORA_LEN_ZERO = 4
};

#pragma pack(push, 4)
typedef struct AuroraLength {
  uint8_t kind;        // AuroraLengthKind
  uint8_t reserved[3];
  float value;         // px 或百分比数值
} AuroraLength;        // 8 字节

// 标签类别：只保留影响盒类型判断的几种
enum AuroraLtTag {
  AURORA_LT_TAG_NORMAL = 0,
  AURORA_LT_TAG_IMG = 1,
  AURORA_LT_TAG_SVG = 2,
  AURORA_LT_TAG_BR = 3,
  AURORA_LT_TAG_INPUT = 4,
  AURORA_LT_TAG_TEXTAREA = 5,
  AURORA_LT_TAG_SELECT = 6,
  AURORA_LT_TAG_BUTTON = 7
};

// display 取值：与 js/layout.js 的字符串判断一一对应
enum AuroraLtDisplay {
  AURORA_LT_DISPLAY_BLOCK = 0,
  AURORA_LT_DISPLAY_INLINE = 1,
  AURORA_LT_DISPLAY_INLINE_BLOCK = 2,
  AURORA_LT_DISPLAY_FLEX = 3,
  AURORA_LT_DISPLAY_INLINE_FLEX = 4,
  AURORA_LT_DISPLAY_GRID = 5,
  AURORA_LT_DISPLAY_INLINE_GRID = 6,
  AURORA_LT_DISPLAY_INLINE_TABLE = 7,
  AURORA_LT_DISPLAY_TABLE = 8,
  AURORA_LT_DISPLAY_TABLE_ROW = 9,
  AURORA_LT_DISPLAY_TABLE_CELL = 10,
  AURORA_LT_DISPLAY_TABLE_ROW_GROUP = 11,
  AURORA_LT_DISPLAY_LIST_ITEM = 12,
  AURORA_LT_DISPLAY_CONTENTS = 13,
  AURORA_LT_DISPLAY_NONE = 14,
  AURORA_LT_DISPLAY_OTHER = 15
};

// 节点标记
#define AURORA_LT_FLAG_OUT_OF_FLOW 0x0001u   // position:absolute/fixed
#define AURORA_LT_FLAG_PSEUDO      0x0002u   // 该元素带 ::before/::after
#define AURORA_LT_FLAG_FLOAT       0x0004u   // float 非 none
#define AURORA_LT_FLAG_REL_OFFSET  0x0008u   // relative 且设置了偏移
#define AURORA_LT_FLAG_ASPECT      0x0010u   // 设置了 aspect-ratio
#define AURORA_LT_FLAG_NONSPACE    0x0020u   // 文本节点含非空白字符
#define AURORA_LT_FLAG_EMPTY_TEXT  0x0040u   // 文本节点内容为空串

// 节点类别
#define AURORA_LT_NODE_ELEMENT 0
#define AURORA_LT_NODE_TEXT 1

typedef struct AuroraLtHeader {
  uint32_t nodeCount;
  uint32_t nodeOff;        // 相对 inputPtr
  uint32_t rootId;         // documentElement 节点 id
  uint32_t reserved;
  float viewportWidth;
  float viewportHeight;
  uint32_t reserved2;
  uint32_t reserved3;
} AuroraLtHeader;          // 32 字节

typedef struct AuroraLtNode {
  uint32_t parent;         // 0xFFFFFFFF 表示无父节点
  uint32_t firstChild;
  uint32_t nextSibling;
  uint16_t display;        // AuroraLtDisplay
  uint16_t flags;          // AURORA_LT_FLAG_*
  uint8_t nodeKind;        // AURORA_LT_NODE_*
  uint8_t tag;             // AuroraLtTag
  uint8_t boxSizing;       // 0 content-box，1 border-box
  uint8_t reserved0;
  AuroraLength width, height;
  AuroraLength minWidth, maxWidth;
  AuroraLength minHeight, maxHeight;
  AuroraLength margin[4];  // top, right, bottom, left
  AuroraLength padding[4]; // top, right, bottom, left
  float border[4];         // top, right, bottom, left（px）
} AuroraLtNode;            // 148 字节

#pragma pack(pop)

// 盒树 + 块级布局入口。
// inputPtr 指向 AuroraLtHeader；outBoxesPtr 指向 AuroraBox 数组
// （复用 aurora_kernel.h 的 40 字节结构）。
// 返回写入的盒数量；返回 0 表示不支持或失败，调用方回退 JS。
uint32_t aurora_layout_tree(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity);

// P2a 能力就绪标志：1 表示盒树/块级布局可用（默认仍由 JS 渲染）
int aurora_layout_tree_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_LAYOUT_TREE_H
