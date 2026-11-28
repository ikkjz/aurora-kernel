#ifndef AURORA_LAYOUT_FULL_H
#define AURORA_LAYOUT_FULL_H

#include <stdint.h>
#include "aurora_layout_tree.h"

// P2b 集成：盒树 + 块级流式 + flex + 行内格式化的整树布局 ABI。
//
// 设计约束（与 P2a / P2c-1 一致）：
// 1. 只新增导出与结构，不改动既有稳定 ABI；JS 与 wasm 同构建产物同步升级；
// 2. 文本测量仍在 JS：调用方为每个行内容器序列化一份行内负载
//    （AuroraLtInlineHeader + items + text/chain/box 池），C++ 只做断行与几何；
// 3. C++ 无法完整处理（图片、表单控件、grid/table、浮动、定位、伪元素等）时
//    返回 0，调用方回退 JS。
//
// 输入内存布局（相对 inputPtr）：
//   AuroraLtFullHeader（48 字节）
//   AuroraLtNode[nodeCount]（148 字节/条，base.nodeOff 指向这里）
//   AuroraFlexStyle[flexCount]（40 字节/条，base.reserved2/reserved3，按节点 id 索引）
//   AuroraLtInlineEntry[inlineCount]（16 字节/条，inlineTableOff 指向这里）
//   const float textWidth[nodeCount]（textWidthOff 指向这里，文本节点的单行固有宽度）
//   各条目的行内负载（AuroraLtInlineHeader 起始，dataOff 相对 inputPtr）
//
// 输出：与 aurora_layout_tree 相同的 AuroraBox 数组（40 字节/条，DFS 顺序）。

#ifdef __cplusplus
extern "C" {
#endif

typedef struct AuroraLtFullHeader {
  AuroraLtHeader base;      // 32 字节；nodeOff 通常为 48
  uint32_t inlineTableOff;  // 相对 inputPtr
  uint32_t inlineTableCount;
  uint32_t textWidthOff;    // 相对 inputPtr：按节点 id 索引的 const float 文本固有宽度表
  uint32_t textWidthCount;  // 表长度（通常等于 nodeCount）
} AuroraLtFullHeader;       // 48 字节

// 行内容器索引项。
//   ordinal == 0xFFFFFFFF：owner 元素盒自身就是行内容器（如作为 flex 项的行内元素）；
//   其它值：该元素下第 ordinal 个匿名行盒。
typedef struct AuroraLtInlineEntry {
  uint32_t ownerNodeId;
  uint32_t ordinal;
  uint32_t dataOff;         // 相对 inputPtr，指向 AuroraLtInlineHeader
  uint32_t dataLength;      // 负载字节数
} AuroraLtInlineEntry;      // 16 字节

// 整树布局入口。返回写入的盒数量；0 表示不支持或失败，调用方回退 JS。
uint32_t aurora_layout_full(uint32_t inputPtr, uint32_t outBoxesPtr, uint32_t outCapacity);

// P2b 集成能力就绪标志：1 表示整树（含行内）布局可用（默认仍由 JS 渲染）。
int aurora_layout_full_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_LAYOUT_FULL_H
