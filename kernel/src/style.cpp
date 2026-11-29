#include "aurora_style.h"
#include "aurora_selector_match.h"

// P4-1：样式级联的 C++ 实现。
// 语义逐条对齐 js/style.js 的 computeStyle 匹配循环：
//   - 按规则表顺序遍历；每条规则按选择器文档序尝试匹配；
//   - 命中第一个选择器后取它的特异性，收集该规则全部声明并跳出该规则；
//   - 无法判定（aurora_selector_matches 返回 0xFFFFFFFF）时整节点标记回退。
// 内联样式、排序、var()、继承与计算值仍由 JS 处理，保证逐属性零差异。

namespace {

const uint32_t UNKNOWN = 0xFFFFFFFFu;

const uint32_t NODE_SIZE = 64;      // AuroraDomNode
const uint32_t NODE_TYPE_OFF = 60;

// 静态上限：超出时整体回退 JS（opt-in 阶段可接受）
const uint32_t MAX_RULES = 2048;
const uint32_t MAX_SELS = 8192;

struct RuleEntry {
  uint32_t order;
  uint32_t selOff;
  uint32_t selCount;
  uint32_t declOff;   // 相对规则表起始的字节偏移
  uint32_t declCount;
};

struct SelEntry {
  uint32_t recAddr;
  uint32_t keyOff;    // 相对规则表起始
  uint32_t keyLen;
  uint16_t keyType;   // 0=通用 1=id 2=class 3=tag
  uint16_t specA;
  uint16_t specB;
  uint16_t specC;
};

RuleEntry g_rules[MAX_RULES];
SelEntry g_sels[MAX_SELS];
uint32_t g_ruleCount = 0;
uint32_t g_selCount = 0;

inline uint32_t rd32(const uint8_t* p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
         ((uint32_t)p[3] << 24);
}

inline uint16_t rd16(const uint8_t* p) {
  return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

inline void wr32(uint8_t* p, uint32_t v) {
  p[0] = (uint8_t)(v & 0xFF);
  p[1] = (uint8_t)((v >> 8) & 0xFF);
  p[2] = (uint8_t)((v >> 16) & 0xFF);
  p[3] = (uint8_t)((v >> 24) & 0xFF);
}

inline uint32_t pad4(uint32_t n) { return (n + 3u) & ~3u; }

inline uint8_t lower(uint8_t c) {
  return (c >= 'A' && c <= 'Z') ? (uint8_t)(c + 32) : c;
}

inline bool eqB(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn) {
  if (an != bn) return false;
  for (uint32_t i = 0; i < an; i++) if (a[i] != b[i]) return false;
  return true;
}

inline bool eqCI(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn) {
  if (an != bn) return false;
  for (uint32_t i = 0; i < an; i++) if (lower(a[i]) != lower(b[i])) return false;
  return true;
}

inline bool eqCILit(const uint8_t* a, uint32_t an, const char* lit, uint32_t ln) {
  if (an != ln) return false;
  for (uint32_t i = 0; i < ln; i++) if (lower(a[i]) != (uint8_t)lit[i]) return false;
  return true;
}

// p 为空时只累计长度（用于容量探测）
struct Out {
  uint8_t* p;
  uint32_t cap;
  uint32_t pos;
  bool ovf;

  bool ensure(uint32_t n) {
    if (!p) return true;
    if (pos + n > cap) { ovf = true; return false; }
    return true;
  }
  void u32(uint32_t v) {
    if (p) { if (!ensure(4)) return; wr32(p + pos, v); }
    pos += 4;
  }
  void u16(uint16_t v) {
    if (p) {
      if (!ensure(2)) return;
      p[pos] = (uint8_t)(v & 0xFF);
      p[pos + 1] = (uint8_t)((v >> 8) & 0xFF);
    }
    pos += 2;
  }
  void u8(uint8_t v) {
    if (p) { if (!ensure(1)) return; p[pos] = v; }
    pos += 1;
  }
  void bytes(const uint8_t* s, uint32_t n) {
    if (p) {
      if (!ensure(n)) return;
      for (uint32_t i = 0; i < n; i++) p[pos + i] = s[i];
    }
    pos += n;
  }
  void zero(uint32_t n) {
    if (p) {
      if (!ensure(n)) return;
      for (uint32_t i = 0; i < n; i++) p[pos + i] = 0;
    }
    pos += n;
  }
};

// 解析规则表到静态数组；失败返回 false（调用方回退）
bool parseRules(uint32_t rulesPtr) {
  const uint8_t* base = (const uint8_t*)(uintptr_t)rulesPtr;
  if (!base) return false;
  const uint8_t* p = base;
  uint32_t ruleCount = rd32(p); p += 4;
  if (ruleCount > MAX_RULES) return false;

  g_ruleCount = 0;
  g_selCount = 0;
  for (uint32_t r = 0; r < ruleCount; r++) {
    uint32_t order = rd32(p); p += 4;
    uint32_t selCount = rd32(p); p += 4;
    if (g_selCount + selCount > MAX_SELS) return false;
    uint32_t selOff = g_selCount;
    for (uint32_t s = 0; s < selCount; s++) {
      uint32_t rec = rd32(p); p += 4;
      uint16_t a = rd16(p); p += 2;
      uint16_t b = rd16(p); p += 2;
      uint16_t c = rd16(p); p += 2;
      uint16_t kt = rd16(p); p += 2;
      uint32_t keyLen = rd32(p); p += 4;
      uint32_t keyOff = (uint32_t)(p - base);
      p += pad4(keyLen);
      SelEntry& e = g_sels[g_selCount++];
      e.recAddr = rec;
      e.keyOff = keyOff;
      e.keyLen = keyLen;
      e.keyType = kt;
      e.specA = a;
      e.specB = b;
      e.specC = c;
    }
    uint32_t declCount = rd32(p); p += 4;
    uint32_t declOff = (uint32_t)(p - base);
    for (uint32_t d = 0; d < declCount; d++) {
      uint32_t propLen = rd32(p); p += 4;
      p += pad4(propLen);
      uint32_t valLen = rd32(p); p += 4;
      p += pad4(valLen);
      p += 4;  // important + reserved[3]
    }
    RuleEntry& re = g_rules[g_ruleCount++];
    re.order = order;
    re.selOff = selOff;
    re.selCount = selCount;
    re.declOff = declOff;
    re.declCount = declCount;
  }
  return true;
}

// 末段索引键预筛：只做“能否可能匹配”的判断，宁可多放行也不漏
bool keyMatches(const uint8_t* domBase, const uint8_t* rulesBase,
                const AuroraDomNode* node, const SelEntry& sel) {
  if (sel.keyType == 0) return true;
  const uint8_t* key = rulesBase + sel.keyOff;
  uint32_t tn = sel.keyLen;

  if (sel.keyType == 2) {  // class：在 " a b " 中做整词匹配
    const uint8_t* s = domBase + node->classOff;
    uint32_t n = node->classLen;
    if (tn == 0 || n < tn) return false;
    for (uint32_t i = 0; i + tn <= n; i++) {
      if ((i == 0 || s[i - 1] == ' ') && (i + tn == n || s[i + tn] == ' ') &&
          eqB(s + i, tn, key, tn)) return true;
    }
    return false;
  }

  if (sel.keyType == 3) {  // tag：大小写不敏感
    return eqCI(domBase + node->tagOff, node->tagLen, key, tn);
  }

  // id：遍历属性表找 id
  const uint8_t* attrs = domBase + node->attrOff;
  for (uint32_t i = 0; i < node->attrCount; i++) {
    const uint8_t* at = attrs + i * 16;
    uint32_t nameOff = rd32(at);
    uint32_t nameLen = rd32(at + 4);
    if (eqCILit(domBase + nameOff, nameLen, "id", 2)) {
      uint32_t valOff = rd32(at + 8);
      uint32_t valLen = rd32(at + 12);
      return eqB(domBase + valOff, valLen, key, tn);
    }
  }
  return false;
}


uint32_t emitDecls(Out& out, const uint8_t* base, const RuleEntry& rule,
                   uint16_t specA, uint16_t specB, uint16_t specC) {
  const uint8_t* p = base + rule.declOff;
  for (uint32_t d = 0; d < rule.declCount; d++) {
    uint32_t propLen = rd32(p); p += 4;
    const uint8_t* prop = p;
    p += pad4(propLen);
    uint32_t valLen = rd32(p); p += 4;
    const uint8_t* val = p;
    p += pad4(valLen);
    uint8_t important = p[0];
    p += 4;

    out.u32(propLen);
    out.bytes(prop, propLen);
    out.zero(pad4(propLen) - propLen);
    out.u32(valLen);
    out.bytes(val, valLen);
    out.zero(pad4(valLen) - valLen);
    out.u8(important);
    out.u8(0);  // inline
    out.u16(specA);
    out.u16(specB);
    out.u16(specC);
    out.u32(rule.order);
  }
  return rule.declCount;
}

uint32_t cascade(uint32_t domPtr, uint32_t rulesPtr, uint32_t outPtr, uint32_t outCap) {
  if (!domPtr || !rulesPtr) return 0;
  if (!parseRules(rulesPtr)) return 0;
  const uint8_t* rulesBase = (const uint8_t*)(uintptr_t)rulesPtr;

  const AuroraDomHeader* h = (const AuroraDomHeader*)(uintptr_t)domPtr;
  uint32_t nodeCount = h->nodeCount;
  uint32_t nodeOff = h->nodeOff;
  const uint8_t* domBase = (const uint8_t*)(uintptr_t)domPtr;

  Out out;
  out.p = outPtr ? (uint8_t*)(uintptr_t)outPtr : 0;
  out.cap = outCap;
  out.pos = 0;
  out.ovf = false;

  out.u32(nodeCount);

  for (uint32_t nodeId = 0; nodeId < nodeCount; nodeId++) {
    uint8_t nodeType = domBase[nodeOff + nodeId * NODE_SIZE + NODE_TYPE_OFF];
    if (nodeType != 1) {
      // 文本/注释/文档节点不参与样式计算
      out.u32(0);
      continue;
    }

    const AuroraDomNode* node =
        (const AuroraDomNode*)(domBase + nodeOff + nodeId * NODE_SIZE);

    uint32_t headerPos = out.pos;
    out.u32(0);  // 声明数占位

    uint32_t declCount = 0;
    bool unsupported = false;

    for (uint32_t r = 0; r < g_ruleCount; r++) {
      const RuleEntry& rule = g_rules[r];
      if (rule.selCount == 0) continue;

      bool matched = false;
      uint16_t specA = 0, specB = 0, specC = 0;
      for (uint32_t k = 0; k < rule.selCount; k++) {
        const SelEntry& sel = g_sels[rule.selOff + k];
        if (!keyMatches(domBase, rulesBase, node, sel)) continue;
        uint32_t res = aurora_selector_matches(domPtr, nodeId, sel.recAddr);
        if (res == UNKNOWN) { unsupported = true; break; }
        if (res == 1) {
          matched = true;
          specA = sel.specA;
          specB = sel.specB;
          specC = sel.specC;
          break;
        }
      }
      if (unsupported) break;
      if (matched) {
        declCount += emitDecls(out, rulesBase, rule, specA, specB, specC);
      }
    }

    if (unsupported) {
      // 回退到占位之后并写哨兵；已写出的声明由后续节点覆盖
      out.pos = headerPos;
      out.u32(UNKNOWN);
    } else if (out.p) {
      // 回填声明数
      if (headerPos + 4 <= out.cap) wr32(out.p + headerPos, declCount);
      else out.ovf = true;
    }
  }

  if (out.ovf) return 0;
  return out.pos;
}

}  // namespace

extern "C" {

int aurora_style_ready(void) {
  return 1;
}

uint32_t aurora_style_cascade(uint32_t domPtr, uint32_t rulesPtr,
                              uint32_t outPtr, uint32_t outCap) {
  // outPtr==0 或 outCap==0：只计算所需字节数
  return cascade(domPtr, rulesPtr, outPtr, outCap);
}

}  // extern "C"
