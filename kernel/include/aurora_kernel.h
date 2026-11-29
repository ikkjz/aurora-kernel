// Aurora 内核 ABI（C++ / WebAssembly 与 JS 之间的唯一契约）
//
// 设计原则：
// 1. 跨语言边界只传「一块线性内存 + 偏移量」，不传对象、不传字符串。
// 2. 所有结构体为 POD、定长、小端；JS 侧用 DataView 按同一布局读写。
// 3. ABI 版本变化时递增 AURORA_ABI_VERSION，JS 侧不匹配即回退纯 JS 实现。

#ifndef AURORA_KERNEL_H
#define AURORA_KERNEL_H

#include <stdint.h>

#define AURORA_ABI_VERSION 1u

// 无效索引
#define AURORA_NONE 0xFFFFFFFFu

// ---- 节点表：DOM 的扁平化表示，树结构用索引表达 ----
enum AuroraNodeType {
  AURORA_NODE_ELEMENT = 1,
  AURORA_NODE_TEXT = 2
};

#pragma pack(push, 4)
typedef struct AuroraNode {
  uint32_t parent;       // 父节点索引，根节点为 AURORA_NONE
  uint32_t firstChild;   // 首个子节点索引
  uint32_t nextSibling;  // 下一个兄弟节点索引
  uint32_t styleIndex;   // 指向样式表，暂为 0
  uint32_t textOffset;   // 文本池（UTF-8）偏移
  uint32_t textLength;   // 文本字节数
  uint16_t type;         // AuroraNodeType
  uint16_t flags;        // 预留：可见性、是否为块级等
} AuroraNode;            // 28 字节

// ---- 布局输出：盒模型 ----
typedef struct AuroraBox {
  uint32_t node;                          // 对应 AuroraNode 索引
  float x, y, width, height;              // 边框盒
  float contentX, contentY;               // 内容盒原点
  float contentWidth, contentHeight;      // 内容盒尺寸
  float scrollHeight;                     // 内容滚动高度
} AuroraBox;                              // 40 字节

// ---- 绘制指令：JS 侧执行到 Canvas，C++ 只负责生成 ----
enum AuroraOpKind {
  AURORA_OP_FILL_RECT = 1,
  AURORA_OP_FILL_TEXT = 2,
  AURORA_OP_DRAW_IMAGE = 3,
  AURORA_OP_PUSH_CLIP = 4,
  AURORA_OP_PUSH_TRANSFORM = 5,
  AURORA_OP_POP = 6,
  AURORA_OP_CALLBACK = 7   // P3：复杂盒由 JS 回调绘制整棵子树，arg0=盒的 DFS 扁平索引
};

typedef struct AuroraDisplayOp {
  uint16_t kind;          // AuroraOpKind
  uint16_t flags;         // 预留
  uint32_t arg0;          // 节点索引 / 文本偏移 / 图片索引
  uint32_t arg1;          // 文本长度 / 图片高度等
  float x, y, width, height;
  float a, b, c, d;       // 颜色或变换分量
} AuroraDisplayOp;        // 44 字节
#pragma pack(pop)

// 布局输入：节点表 + 文本池 + 视口尺寸
typedef struct AuroraLayoutInput {
  const AuroraNode* nodes;
  uint32_t nodeCount;
  const uint8_t* textPool;   // UTF-8
  uint32_t textPoolLength;
  float viewportWidth;
  float viewportHeight;
} AuroraLayoutInput;

#ifdef __cplusplus
extern "C" {
#endif

// ABI 版本，JS 侧用于握手校验
int aurora_kernel_version(void);

// 结构体尺寸自检，JS 侧校验内存布局是否一致
// 返回值编码：node<<20 | box<<10 | op
uint32_t aurora_self_check(void);

// 布局入口：返回写入 outBoxes 的盒数量；返回 0 表示本版本尚未实现，JS 回退
uint32_t aurora_layout(const AuroraLayoutInput* input,
                       AuroraBox* outBoxes,
                       uint32_t outCapacity);

// 布局能力就绪标志：1 表示 C++ 布局已可用，JS 才切换后端；P0 返回 0
int aurora_layout_ready(void);

// 绘制指令生成（P3）：input 为 aurora_layout_full 同款序列化输入（含绘制样式表），
// 内部完成盒树构建与布局后遍历生成扁平 op；返回写入指令数，0 表示不可用（JS 回退）。
uint32_t aurora_record_display_list(uint32_t inputPtr,
                                    uint32_t outOpsPtr,
                                    uint32_t outCapacity);

// 绘制能力就绪标志：1 表示 C++ display list 生成可用；未启用时返回 0
int aurora_paint_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_KERNEL_H
