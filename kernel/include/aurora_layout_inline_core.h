#ifndef AURORA_LAYOUT_INLINE_CORE_H
#define AURORA_LAYOUT_INLINE_CORE_H

#include <stdint.h>

// P2b 集成：行内布局核心的 C++ 内部接口（不导出、不属于稳定 ABI）。
//
// aurora_layout_full 在整树布局时需要复用同一套行断 / 行高 / ranges 实现：
// 容器几何由 C++ 计算，行内条目（含预量宽度）仍由 JS 提供；
// 原子盒（inline-block / image 等）由整树布局先行排版，再按片段落点平移。

namespace aurora_inline_core {

// 计算一次行内格式化。
//   input      AuroraLtInlineHeader 起始地址；负载内 item/text/chain 偏移均相对该地址
//   out        输出缓冲区；writeOutput 为 false 时可为 0
//   override   为 true 时用 contentX/contentY/contentW 覆盖 header 里的几何
// 返回 1 表示成功（writeOutput 为 true 时返回写入字节数），0 表示不支持或失败。
uint32_t compute(const uint8_t* input, uint8_t* out, uint32_t outCapacity,
                 bool writeOutput, bool overrideGeom,
                 float contentX, float contentY, float contentW);

// 最近一次 compute 的内容底部（无行时等于传入的 contentY）
float lastContentBottom();

// 最近一次 compute 中原子盒片段的落点（按行内 item 顺序记录）
uint32_t lastAtomicCount();
bool lastAtomic(uint32_t index, uint32_t& itemIndex, float& x, float& y);

}  // namespace aurora_inline_core

#endif // AURORA_LAYOUT_INLINE_CORE_H
