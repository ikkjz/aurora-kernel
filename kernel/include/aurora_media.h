#ifndef AURORA_MEDIA_H
#define AURORA_MEDIA_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// 媒体查询求值 ABI（P1b）：语义与 js/css-parser.js 的 matchesMedia 完全一致。
//
// 输入区约定与 CSS 解析相同：调用方把 UTF-8 查询串写到 wasm 线性内存，
// 并保证长度不超过 2048 字节（超长返回 -1，调用方回退 JS）。
//
// 返回：1 命中；0 不命中；0xFFFFFFFF 表示无法处理（调用方回退 JS）。
uint32_t aurora_media_matches(uint32_t qPtr, uint32_t qLen, double vw, double vh);

// 媒体求值能力就绪标志：1 表示可切换到 C++ 实现
int aurora_media_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_MEDIA_H
