#ifndef AURORA_SELECTOR_MATCH_H
#define AURORA_SELECTOR_MATCH_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// 选择器匹配 ABI（P1c-2）。
//
// JS 在每次样式计算前把 DOM 快照写入 wasm 线性内存，然后按
// (DOM 快照, 节点 id, 序列化选择器) 三元组查询匹配结果。
// 序列化选择器与 aurora_selector_parse 的记录格式一致（单条记录，不含 count）。
//
// 返回：1 匹配；0 不匹配；0xFFFFFFFF 表示无法判定（调用方回退 JS）。

#pragma pack(push, 4)
typedef struct AuroraDomHeader {
  uint32_t nodeCount;
  uint32_t nodeOff;      // 相对 domPtr
  uint32_t focus;        // 节点 id；0xFFFFFFFF 表示无
  uint32_t active;
  uint32_t hoverCount;
  uint32_t hoverOff;     // 相对 domPtr，u32 数组
  uint32_t rootId;
  uint32_t reserved;
} AuroraDomHeader;      // 32 字节

// 节点：字符串/属性表偏移均相对 domPtr
typedef struct AuroraDomNode {
  uint32_t parent;        // 0xFFFFFFFF 表示无父节点
  uint32_t firstChild;
  uint32_t nextSibling;
  uint32_t prevSibling;
  uint32_t tagOff, tagLen;
  uint32_t classOff, classLen;   // 形如 " a b "
  uint32_t attrOff, attrCount;
  uint32_t siblingIndex, siblingCount;  // 元素兄弟序号（1 起）
  uint32_t typeIndex, typeCount;        // 同标签元素序号（1 起）
  uint32_t textLen;       // 文本节点长度（供 :empty 预判参考）
  uint8_t nodeType;       // 1 元素 3 文本 8 注释 9 文档
  uint8_t empty;          // 1 表示 :empty 成立
  uint8_t checked;        // 0 否 1 是 2 未设置（回落属性）
  uint8_t reserved;
} AuroraDomNode;        // 64 字节

typedef struct AuroraDomAttr {
  uint32_t nameOff, nameLen;
  uint32_t valOff, valLen;
} AuroraDomAttr;        // 16 字节
#pragma pack(pop)

uint32_t aurora_selector_matches(uint32_t domPtr, uint32_t nodeId, uint32_t selPtr);

// 匹配能力就绪标志：1 表示可切换到 C++ 实现
int aurora_match_ready(void);

#ifdef __cplusplus
}
#endif

#endif // AURORA_SELECTOR_MATCH_H
