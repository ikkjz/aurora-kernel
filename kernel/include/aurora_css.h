#ifndef AURORA_CSS_H
#define AURORA_CSS_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// CSS 解析 ABI（P1a）：仅解析规则与声明，选择器与媒体求值仍由 JS 负责。
//
// 内存约定由 JS 侧提供：
//   [cssPtr, cssPtr+cssLen)          原始 CSS 文本（UTF-8）
//   [cssPtr+cssLen, +cssLen)         C++ 写入去注释文本的临时区
//   [outPtr, outPtr+outCap)          序列化输出区
//
// 输出编码（小端，流式、可递归）：
//   u32 ruleCount
//   rule:
//     u8  type        0=style 1=media 2=font-face
//     u8  flags
//     u16 reserved
//     u32 order
//     u32 aLen, aBytes      style: 选择器原文；media: 查询字符串；font-face: 长度 0
//     u32 declCount
//       decl: u32 propLen, propBytes, u32 valLen, valBytes, u8 important
//     u32 childCount        仅 media 非零
//       child...            递归的 rule
//   font-face / style 的 childCount 恒为 0
//
// 返回值：写入字节数；0 表示输出区不足（调用方扩容后重试）。
uint32_t aurora_css_parse(uint32_t cssPtr, uint32_t cssLen,
                          uint32_t outPtr, uint32_t outCap);

// 解析声明列表（用于内联 style），输出：
//   u32 count
//   decl: u32 propLen, propBytes, u32 valLen, valBytes, u8 important
uint32_t aurora_css_parse_declarations(uint32_t txtPtr, uint32_t txtLen,
                                       uint32_t outPtr, uint32_t outCap);

// CSS 解析能力就绪标志：1 表示可切换到 C++ 解析
int aurora_css_ready(void);

// 线性内存中可供 JS 使用的起始地址（静态数据与栈之后），调用方从这里开始
// 布置输入 / 临时 / 输出区，避免覆盖栈。
uint32_t aurora_mem_base(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_CSS_H
