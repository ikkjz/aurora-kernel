#ifndef AURORA_STYLE_H
#define AURORA_STYLE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// 样式级联 ABI（P4-1）。
//
// 把「候选规则匹配 + 声明收集」从 js/style.js 的 computeStyle 迁到 C++。
// var() 替换、简写展开、继承、默认值与计算值归一化仍由 JS 负责。
//
// 输入：domPtr 为 AuroraDomHeader 起始地址（见 aurora_selector_match.h），
// rulesPtr 为 JS 构造的规则表（小端）：
//
//   u32 ruleCount
//   rule:
//     u32 order
//     u32 selCount
//     sel:
//       u32 recordAddr      已序列化的单条选择器记录地址（aurora_selector_parse 产物）
//       u16 specA
//       u16 specB
//       u16 specC
//       u16 keyType         末段复合选择器的索引键：0=通用 1=id 2=class 3=tag
//       u32 keyLen
//       u8  keyBytes[keyLen] 键字符串；4 字节对齐，尾部零填充
//                            （与 js/style.js buildRuleIndex 的末段取键规则一致，仅作候选预筛，
//                             不会漏掉可匹配的规则）
//     u32 declCount
//     decl:
//       u32 propLen
//       u8  propBytes[propLen]      4 字节对齐，尾部零填充
//       u32 valLen
//       u8  valBytes[valLen]        4 字节对齐，尾部零填充
//       u8  important
//       u8  reserved[3]
//
// 输出（小端）：
//   u32 nodeCount                与 DOM 快照一致
//   node（按 nodeId 顺序，每节点一段）:
//     u32 declCount              0xFFFFFFFF 表示该节点无法判定，JS 需回退
//     decl:
//       u32 propLen
//       u8  propBytes[propLen]    4 字节对齐
//       u32 valLen
//       u8  valBytes[valLen]      4 字节对齐
//       u8  important
//       u8  inline                恒 0（内联样式仍由 JS 追加）
//       u16 specA
//       u16 specB
//       u16 specC
//       u32 order
//
// 调用约定：
//   - outPtr 为 0 或 outCap 为 0 时只计算所需字节数，不写内存。
//   - 返回写入（或所需）字节数；输出区不足或规则表超出静态上限时返回 0。
uint32_t aurora_style_cascade(uint32_t domPtr, uint32_t rulesPtr,
                              uint32_t outPtr, uint32_t outCap);

// 级联能力就绪标志：1 表示可切换到 C++ 实现
int aurora_style_ready(void);

#ifdef __cplusplus
}
#endif

#endif  // AURORA_STYLE_H
