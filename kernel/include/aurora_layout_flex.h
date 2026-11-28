#ifndef AURORA_LAYOUT_FLEX_H
#define AURORA_LAYOUT_FLEX_H

#include <stdint.h>
#include "aurora_layout_tree.h"

// P2c-1：flex 容器布局的 ABI 扩展。
//
// 输入复用 P2a 的 AuroraLtHeader + AuroraLtNode 节点表（布局快照格式不变），
// 额外数据通过 header 的两个保留位挂接：
//   reserved2 = flexMetaOff（相对 inputPtr 的偏移，0 表示没有）
//   reserved3 = flexMetaCount（通常等于 nodeCount）
// 偏移处是 AuroraFlexStyle[flexMetaCount]，按节点 id 索引；文本节点写零即可。
//
// 这样 aurora_layout_tree 的输入/输出完全不变（flex 仍回退），
// aurora_layout_flex 才按 flex 语义布局；两者共用同一套盒树与块级核心。
//
// 支持范围：flex 容器只允许块级 / 嵌套 flex 子项（无文本、无行内、无图片/表单、
// 无浮动、无绝对定位）。任何不支持的场景返回 0，由 JS 回退。

#ifdef __cplusplus
extern "C" {
#endif

// flex-direction
enum AuroraFlexDir {
  AURORA_FLEX_DIR_ROW = 0,
  AURORA_FLEX_DIR_ROW_REVERSE = 1,
  AURORA_FLEX_DIR_COLUMN = 2,
  AURORA_FLEX_DIR_COLUMN_REVERSE = 3
};

// flex-wrap
enum AuroraFlexWrap {
  AURORA_FLEX_WRAP_NOWRAP = 0,
  AURORA_FLEX_WRAP_WRAP = 1,
  AURORA_FLEX_WRAP_WRAP_REVERSE = 2
};

// justify-content 归一化：flex-start / center / flex-end|end / space-*
enum AuroraFlexJustify {
  AURORA_FLEX_JUSTIFY_START = 0,
  AURORA_FLEX_JUSTIFY_CENTER = 1,
  AURORA_FLEX_JUSTIFY_END = 2,
  AURORA_FLEX_JUSTIFY_SPACE_BETWEEN = 3,
  AURORA_FLEX_JUSTIFY_SPACE_AROUND = 4,
  AURORA_FLEX_JUSTIFY_SPACE_EVENLY = 5
};

// align-items / align-self 归一化：除 stretch / center / end 外都按起始对齐处理
enum AuroraFlexAlign {
  AURORA_FLEX_ALIGN_STRETCH = 0,
  AURORA_FLEX_ALIGN_START = 1,
  AURORA_FLEX_ALIGN_CENTER = 2,
  AURORA_FLEX_ALIGN_END = 3,
  AURORA_FLEX_ALIGN_AUTO = 4        // 仅 align-self 使用
};

#pragma pack(push, 4)
typedef struct AuroraFlexStyle {
  uint8_t direction;      // AuroraFlexDir
  uint8_t wrap;           // AuroraFlexWrap
  uint8_t justify;        // AuroraFlexJustify
  uint8_t align;          // AuroraFlexAlign（align-items）
  uint8_t alignSelf;      // AuroraFlexAlign（align-self，默认 AUTO）
  uint8_t reserved0;
  uint8_t reserved1;
  uint8_t reserved2;
  float grow;             // flex-grow
  float shrink;           // flex-shrink
  AuroraLength flexBasis; // AUTO 表示 auto/content
  AuroraLength rowGap;    // AUTO 表示 normal
  AuroraLength columnGap; // AUTO 表示 normal
} AuroraFlexStyle;        // 40 字节
#pragma pack(pop)

// flex 布局入口：输入布局同 aurora_layout_tree，但 header.reserved2/3 必须指向
// AuroraFlexStyle 表。返回写入的盒数量；0 表示不支持或失败（调用方回退 JS）。
uint32_t aurora_layout_flex(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity);

// P2c-1 能力就绪标志：1 表示 flex 布局可用（默认渲染仍走 JS）
int aurora_layout_flex_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_LAYOUT_FLEX_H
