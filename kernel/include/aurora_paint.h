#ifndef AURORA_PAINT_H
#define AURORA_PAINT_H

#include <stdint.h>
#include "aurora_kernel.h"

// P3：绘制指令生成。
//
// 设计：C++ 遍历盒树生成扁平 AuroraDisplayOp 列表，由 JS 执行到 Canvas。
// 盒分两类：
//   - 简单盒（纯色背景/纯色边框/普通文字，无圆角/阴影/渐变/图片/控件/裁剪/透明度/定位偏移）：
//     C++ 直接生成 FILL_RECT / FILL_TEXT 等原生 op；
//   - 复杂盒（含上述任一复杂特性）：C++ 生成一个 AURORA_OP_CALLBACK，由 JS 执行器
//     调用现有 paintBox 绘制整棵子树，保证像素零差异；C++ 不再递归该子树。
//
// 只新增结构与导出，不改既有稳定 ABI，不升 AURORA_ABI_VERSION。

#ifdef __cplusplus
extern "C" {
#endif

// AuroraPaintStyle.flags 能力位（按节点 id 索引，与盒的 nodeId 对应）
#define AURORA_PAINT_COMPLEX       0x0001u  // 需走 JS 回调绘制整子树
#define AURORA_PAINT_HAS_BG        0x0002u  // 有可原生绘制的纯色背景
#define AURORA_PAINT_HAS_BORDER    0x0004u  // 有可原生绘制的纯色边框
#define AURORA_PAINT_HAS_TEXT      0x0008u  // 该盒有可原生绘制的文本片段
#define AURORA_PAINT_VIS_HIDDEN    0x0010u  // visibility:hidden
#define AURORA_PAINT_IS_TEXT       0x0020u  // 文本盒
#define AURORA_PAINT_IS_ANON       0x0040u  // 匿名盒（不画背景边框）
#define AURORA_PAINT_IS_INLINE     0x0080u  // inline 元素盒（paintBackgroundAndBorder 跳过）
#define AURORA_PAINT_OVERFLOW      0x0100u  // overflow 非 visible
#define AURORA_PAINT_OPACITY       0x0200u  // opacity != 1
#define AURORA_PAINT_POSITIONED    0x0400u  // position 非 static
#define AURORA_PAINT_IS_CONTROL    0x0800u  // 表单控件
#define AURORA_PAINT_IS_IMAGE      0x1000u  // 图片 / svg
#define AURORA_PAINT_HAS_RADII     0x2000u  // border-radius 非零
#define AURORA_PAINT_HAS_BG_IMAGE  0x4000u  // background-image（渐变/图片）
#define AURORA_PAINT_HAS_SHADOW    0x8000u  // box-shadow

// 颜色统一为 0xRRGGBBAA。0 表示「无」（背景透明 / 无边框颜色）。
#pragma pack(push, 4)
typedef struct AuroraPaintStyle {
  uint32_t flags;          // AURORA_PAINT_*
  uint32_t bgColor;        // 背景色；0 表示无背景
  uint32_t borderColor[4]; // top/right/bottom/left；0 表示该边无色
  float    radii[4];       // tl/tr/br/bl 圆角半径
  uint32_t color;          // 文字颜色
  uint16_t fontIndex;      // 字体串池索引（JS 侧查表），0 表示无
  uint16_t reserved0;
  int32_t  zIndex;         // 定位盒 z-index（auto 用 INT32_MIN 哨兵）
  uint8_t  positionKind;   // 0 static,1 relative,2 absolute,3 fixed,4 sticky
  uint8_t  boxType;        // 复用布局 BoxType
  uint8_t  reserved1[2];
} AuroraPaintStyle;        // 56 字节
#pragma pack(pop)

// 绘制能力就绪标志（实现见 layout_tree.cpp）
int aurora_paint_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_PAINT_H
