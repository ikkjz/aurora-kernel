#ifndef AURORA_SELECTOR_H
#define AURORA_SELECTOR_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// 选择器解析 ABI（P1c-1）：与 js/selectors.js 的 parseList 结果逐条对齐。
//
// 输入区约定与 CSS 解析相同：调用方把 UTF-8 选择器文本写到 wasm 线性内存，
// 输出区紧接其后。非法选择器按 JS 行为丢弃，不视为整体失败。
//
// 输出编码（小端）：
//   u32 selectorCount
//   selector:
//     u32 textLen, textBytes           原始选择器文本（已 trim）
//     u32 partCount
//     part:
//       u8  combinator                 0=无 1=后代 2=> 3=+ 4=~
//       u32 tagLen, tagBytes           空表示无标签
//       u32 idLen, idBytes             0 表示无 id
//       u32 classCount, (u32 len, bytes)*
//       u32 attrCount,  attr{u32 nameLen,name; u8 op; u8 ci; u32 valLen,val}
//       u32 pseudoCount,pseudo{u8 code; u8 hasNth; i32 a; i32 b;
//                              u8 hasArg; u32 argLen,arg}
//       u8  pseudoElement              0=无 1=before 2=after
//     u8  pseudoElement                选择器级（与最后一个部分一致）
//     u32 specA, specB, specC
//
// 返回值：写入字节数；0 表示输出区不足（调用方扩容后重试）。
uint32_t aurora_selector_parse(uint32_t textPtr, uint32_t textLen,
                               uint32_t outPtr, uint32_t outCap);

// 选择器解析能力就绪标志：1 表示可切换到 C++ 实现
int aurora_selector_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_SELECTOR_H
