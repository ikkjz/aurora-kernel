#include "aurora_selector_match.h"

// P1c-2：选择器匹配的 C++ 实现。
// DOM 由 JS 侧快照成扁平节点表；选择器沿用 P1c-1 的序列化格式。
// 语义逐条对齐 js/selectors.js 的 matches / matchCompound / matchRelative。

extern "C" uint32_t aurora_selector_parse(uint32_t textPtr, uint32_t textLen,
                                          uint32_t outPtr, uint32_t outCap);

namespace {

const uint32_t UNKNOWN = 0xFFFFFFFFu;
const uint32_t NONE = 0xFFFFFFFFu;
const uint32_t MAX_PARTS = 32;
const uint32_t MAX_CAND = 128;
const uint32_t MAX_STACK = 256;
const uint32_t SCRATCH_CAP = 16384;
const uint32_t MAX_DEPTH = 8;
const uint32_t REC_LIMIT = 4096;

// 参数解析的临时区（栈式分配，匹配结束后回退）
uint8_t g_scratch[SCRATCH_CAP];
uint32_t g_scratchPos = 0;

struct Ctx {
  const uint8_t* base;
  const AuroraDomHeader* h;
  mutable bool unknown;
};

/* ---------------- 基础读取 ---------------- */

inline uint32_t rd32(const uint8_t* p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

inline bool isSpace(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f';
}

inline char lower(char c) { return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c; }

bool eqB(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn) {
  if (an != bn) return false;
  for (uint32_t i = 0; i < an; i++) if (a[i] != b[i]) return false;
  return true;
}

bool eqCI(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn) {
  if (an != bn) return false;
  for (uint32_t i = 0; i < an; i++) if (lower((char)a[i]) != lower((char)b[i])) return false;
  return true;
}

bool startsWithB(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn) {
  if (an < bn) return false;
  for (uint32_t i = 0; i < bn; i++) if (a[i] != b[i]) return false;
  return true;
}

bool endsWithB(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn) {
  if (an < bn) return false;
  for (uint32_t i = 0; i < bn; i++) if (a[an - bn + i] != b[i]) return false;
  return true;
}

bool indexOfB(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn) {
  if (bn == 0 || an < bn) return false;
  for (uint32_t i = 0; i + bn <= an; i++) {
    bool same = true;
    for (uint32_t k = 0; k < bn; k++) if (a[i + k] != b[k]) { same = false; break; }
    if (same) return true;
  }
  return false;
}

// 以空格为边界的整词匹配（等价 ' ' + actual + ' ' 的 indexOf）
bool hasToken(const uint8_t* s, uint32_t n, const uint8_t* tok, uint32_t tn) {
  if (tn == 0) return false;
  for (uint32_t i = 0; i + tn <= n; i++) {
    if (i > 0 && s[i - 1] != ' ') continue;
    bool same = true;
    for (uint32_t k = 0; k < tn; k++) if (s[i + k] != tok[k]) { same = false; break; }
    if (!same) continue;
    if (i + tn < n && s[i + tn] != ' ') continue;
    return true;
  }
  return false;
}

const AuroraDomNode* nodeAt(const Ctx& ctx, uint32_t id) {
  if (id >= ctx.h->nodeCount) return nullptr;
  return (const AuroraDomNode*)(ctx.base + ctx.h->nodeOff) + id;
}

inline const uint8_t* strAt(const Ctx& ctx, uint32_t off) { return ctx.base + off; }

bool findAttr(const Ctx& ctx, const AuroraDomNode* n, const uint8_t* name, uint32_t nn,
              const uint8_t** outVal, uint32_t* outLen) {
  const AuroraDomAttr* at = (const AuroraDomAttr*)(ctx.base + n->attrOff);
  for (uint32_t i = 0; i < n->attrCount; i++) {
    const uint8_t* an = strAt(ctx, at[i].nameOff);
    if (eqB(an, at[i].nameLen, name, nn)) {
      *outVal = strAt(ctx, at[i].valOff);
      *outLen = at[i].valLen;
      return true;
    }
  }
  return false;
}

bool hasAttr(const Ctx& ctx, const AuroraDomNode* n, const char* name) {
  uint32_t nn = 0;
  while (name[nn]) nn++;
  const uint8_t* v;
  uint32_t vl;
  return findAttr(ctx, n, (const uint8_t*)name, nn, &v, &vl);
}

bool tagIs(const Ctx& ctx, const AuroraDomNode* n, const char* tag) {
  uint32_t tn = 0;
  while (tag[tn]) tn++;
  return eqB(strAt(ctx, n->tagOff), n->tagLen, (const uint8_t*)tag, tn);
}

uint32_t prevElement(const Ctx& ctx, uint32_t id) {
  const AuroraDomNode* n = nodeAt(ctx, id);
  if (!n) return NONE;
  uint32_t p = n->prevSibling;
  while (p != NONE) {
    const AuroraDomNode* s = nodeAt(ctx, p);
    if (!s) return NONE;
    if (s->nodeType == 1) return p;
    p = s->prevSibling;
  }
  return NONE;
}

uint32_t nextElement(const Ctx& ctx, uint32_t id) {
  const AuroraDomNode* n = nodeAt(ctx, id);
  if (!n) return NONE;
  uint32_t p = n->nextSibling;
  while (p != NONE) {
    const AuroraDomNode* s = nodeAt(ctx, p);
    if (!s) return NONE;
    if (s->nodeType == 1) return p;
    p = s->nextSibling;
  }
  return NONE;
}

/* ---------------- 选择器记录索引 ---------------- */

struct Part {
  uint8_t comb;  // 0 无 1 后代 2 > 3 + 4 ~
  uint32_t start;
  uint32_t end;
};

struct SelIndex {
  Part parts[MAX_PARTS];
  uint32_t count;
  uint8_t pe;
};

bool readU32(const uint8_t* s, uint32_t n, uint32_t* p, uint32_t* out) {
  if (*p + 4 > n) return false;
  *out = rd32(s + *p);
  *p += 4;
  return true;
}

// 扫描一条选择器记录，返回其总长度；失败返回 0
uint32_t recordLength(const uint8_t* s, uint32_t n) {
  uint32_t p = 0;
  uint32_t len = 0;
  if (!readU32(s, n, &p, &len) || p + len > n) return 0;
  p += len;  // text

  uint32_t parts = 0;
  if (!readU32(s, n, &p, &parts) || parts > MAX_PARTS) return 0;

  for (uint32_t i = 0; i < parts; i++) {
    if (p + 1 > n) return 0;
    p += 1;  // combinator

    if (!readU32(s, n, &p, &len) || p + len > n) return 0;
    p += len;
    if (!readU32(s, n, &p, &len) || p + len > n) return 0;
    p += len;

    uint32_t classes = 0;
    if (!readU32(s, n, &p, &classes)) return 0;
    for (uint32_t k = 0; k < classes; k++) {
      if (!readU32(s, n, &p, &len) || p + len > n) return 0;
      p += len;
    }

    uint32_t attrs = 0;
    if (!readU32(s, n, &p, &attrs)) return 0;
    for (uint32_t k = 0; k < attrs; k++) {
      if (!readU32(s, n, &p, &len) || p + len > n) return 0;
      p += len;
      if (p + 2 > n) return 0;
      p += 2;
      if (!readU32(s, n, &p, &len) || p + len > n) return 0;
      p += len;
    }

    uint32_t pseudos = 0;
    if (!readU32(s, n, &p, &pseudos)) return 0;
    for (uint32_t k = 0; k < pseudos; k++) {
      if (p + 2 > n) return 0;
      p += 2;
      if (p + 8 > n) return 0;
      p += 8;
      if (p + 1 > n) return 0;
      p += 1;
      if (!readU32(s, n, &p, &len) || p + len > n) return 0;
      p += len;
    }

    if (p + 1 > n) return 0;
    p += 1;  // pseudoElement
  }

  if (p + 1 > n) return 0;
  p += 1;       // selector pseudoElement
  if (p + 12 > n) return 0;
  p += 12;      // specificity
  return p;
}

// 解析一条记录的头结构（parts 与 pseudoElement）
bool indexOne(const uint8_t* s, uint32_t n, SelIndex* out) {
  uint32_t p = 0;
  uint32_t textLen = 0;
  if (!readU32(s, n, &p, &textLen) || p + textLen > n) return false;
  p += textLen;

  uint32_t partCount = 0;
  if (!readU32(s, n, &p, &partCount)) return false;
  if (partCount == 0 || partCount > MAX_PARTS) return false;

  for (uint32_t i = 0; i < partCount; i++) {
    if (p + 1 > n) return false;
    Part part;
    part.comb = s[p++];
    part.start = p;

    uint32_t len = 0;
    if (!readU32(s, n, &p, &len) || p + len > n) return false;
    p += len;
    if (!readU32(s, n, &p, &len) || p + len > n) return false;
    p += len;

    uint32_t classes = 0;
    if (!readU32(s, n, &p, &classes)) return false;
    for (uint32_t k = 0; k < classes; k++) {
      if (!readU32(s, n, &p, &len) || p + len > n) return false;
      p += len;
    }

    uint32_t attrs = 0;
    if (!readU32(s, n, &p, &attrs)) return false;
    for (uint32_t k = 0; k < attrs; k++) {
      if (!readU32(s, n, &p, &len) || p + len > n) return false;
      p += len;
      if (p + 2 > n) return false;
      p += 2;
      if (!readU32(s, n, &p, &len) || p + len > n) return false;
      p += len;
    }

    uint32_t pseudos = 0;
    if (!readU32(s, n, &p, &pseudos)) return false;
    for (uint32_t k = 0; k < pseudos; k++) {
      if (p + 2 > n) return false;
      p += 2;
      if (p + 8 > n) return false;
      p += 8;
      if (p + 1 > n) return false;
      p += 1;
      if (!readU32(s, n, &p, &len) || p + len > n) return false;
      p += len;
    }

    if (p + 1 > n) return false;
    p += 1;
    part.end = p;
    out->parts[i] = part;
  }

  if (p + 1 > n) return false;
  out->pe = s[p];
  out->count = partCount;
  return true;
}

/* ---------------- 复合选择器匹配 ---------------- */

// 前向声明
bool matchCompound(const Ctx& ctx, uint32_t nodeId, const uint8_t* s, uint32_t start,
                   uint32_t end, uint32_t depth);
bool matchSelectorFrom(const Ctx& ctx, uint32_t nodeId, const SelIndex& si, int32_t idx,
                       const uint8_t* s, uint32_t depth);
bool matchSelectorRecord(const Ctx& ctx, uint32_t nodeId, const uint8_t* s, uint32_t n,
                         uint32_t depth);
int matchArgList(const Ctx& ctx, uint32_t nodeId, const uint8_t* arg, uint32_t argLen,
                 uint32_t depth);
bool matchHas(const Ctx& ctx, uint32_t nodeId, const uint8_t* arg, uint32_t argLen,
              uint32_t depth);

bool matchNth(int32_t a, int32_t b, uint32_t index) {
  if (a == 0) return (int32_t)index == b;
  int32_t diff = (int32_t)index - b;
  if (diff % a != 0) return false;
  return diff / a >= 0;
}

bool attrCompare(const uint8_t* a, uint32_t an, const uint8_t* b, uint32_t bn, uint8_t op,
                 bool ci) {
  uint8_t la[256];
  uint8_t lb[256];
  if (ci) {
    if (an > sizeof(la) || bn > sizeof(lb)) return false;
    for (uint32_t i = 0; i < an; i++) la[i] = (uint8_t)lower((char)a[i]);
    for (uint32_t i = 0; i < bn; i++) lb[i] = (uint8_t)lower((char)b[i]);
    a = la;
    b = lb;
  }
  switch (op) {
    case 1: return eqB(a, an, b, bn);
    case 2: return hasToken(a, an, b, bn);
    case 3: return eqB(a, an, b, bn) ||
                   (an > bn && startsWithB(a, an, b, bn) && a[bn] == '-');
    case 4: return bn > 0 && startsWithB(a, an, b, bn);
    case 5: return bn > 0 && endsWithB(a, an, b, bn);
    case 6: return bn > 0 && indexOfB(a, an, b, bn);
    default: return true;
  }
}

struct Cursor {
  const uint8_t* s;
  uint32_t p;
  uint32_t end;
  bool ok;

  uint8_t u8() {
    if (!ok || p + 1 > end) { ok = false; return 0; }
    return s[p++];
  }
  uint32_t u32() {
    if (!ok || p + 4 > end) { ok = false; return 0; }
    uint32_t v = rd32(s + p);
    p += 4;
    return v;
  }
  bool bytes(uint32_t len, const uint8_t** out) {
    if (!ok || p + len > end) { ok = false; return false; }
    *out = s + p;
    p += len;
    return true;
  }
};

bool matchCompound(const Ctx& ctx, uint32_t nodeId, const uint8_t* s, uint32_t start,
                   uint32_t end, uint32_t depth) {
  if (depth > MAX_DEPTH) { ctx.unknown = true; return false; }
  const AuroraDomNode* n = nodeAt(ctx, nodeId);
  if (!n || n->nodeType != 1) return false;

  Cursor c = { s, start, end, true };
  const uint8_t* bytes = nullptr;
  uint32_t len = 0;

  len = c.u32();
  if (!c.ok || !c.bytes(len, &bytes)) return false;
  if (len && !eqB(strAt(ctx, n->tagOff), n->tagLen, bytes, len)) return false;

  len = c.u32();
  if (!c.ok || !c.bytes(len, &bytes)) return false;
  if (len) {
    const AuroraDomAttr* at = (const AuroraDomAttr*)(ctx.base + n->attrOff);
    bool found = false;
    for (uint32_t i = 0; i < n->attrCount; i++) {
      const uint8_t* an = strAt(ctx, at[i].nameOff);
      if (at[i].nameLen == 2 && an[0] == 'i' && an[1] == 'd' &&
          eqB(strAt(ctx, at[i].valOff), at[i].valLen, bytes, len)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }

  uint32_t classCount = c.u32();
  if (!c.ok) return false;
  for (uint32_t k = 0; k < classCount; k++) {
    len = c.u32();
    if (!c.ok || !c.bytes(len, &bytes)) return false;
    if (!hasToken(strAt(ctx, n->classOff), n->classLen, bytes, len)) return false;
  }

  uint32_t attrCount = c.u32();
  if (!c.ok) return false;
  for (uint32_t k = 0; k < attrCount; k++) {
    uint32_t nameLen = c.u32();
    const uint8_t* name = nullptr;
    if (!c.ok || !c.bytes(nameLen, &name)) return false;
    uint8_t op = c.u8();
    uint8_t ci = c.u8();
    uint32_t valLen = c.u32();
    const uint8_t* val = nullptr;
    if (!c.ok || !c.bytes(valLen, &val)) return false;

    const uint8_t* actual = nullptr;
    uint32_t actualLen = 0;
    if (!findAttr(ctx, n, name, nameLen, &actual, &actualLen)) return false;
    if (!op) continue;
    if (!attrCompare(actual, actualLen, val, valLen, op, ci != 0)) return false;
  }

  uint32_t pseudoCount = c.u32();
  if (!c.ok) return false;
  for (uint32_t k = 0; k < pseudoCount; k++) {
    uint8_t code = c.u8();
    uint8_t hasNth = c.u8();
    int32_t na = (int32_t)c.u32();
    int32_t nb = (int32_t)c.u32();
    uint8_t hasArg = c.u8();
    uint32_t argLen = c.u32();
    const uint8_t* arg = nullptr;
    if (!c.ok || !c.bytes(argLen, &arg)) return false;
    if (!hasArg) { arg = nullptr; argLen = 0; }
    (void)hasNth;

    switch (code) {
      case 1: {  // hover
        bool hit = false;
        const uint32_t* hover = (const uint32_t*)(ctx.base + ctx.h->hoverOff);
        for (uint32_t i = 0; i < ctx.h->hoverCount; i++) {
          if (hover[i] == nodeId) { hit = true; break; }
        }
        if (!hit) return false;
        break;
      }
      case 2:
        if (ctx.h->active != nodeId) return false;
        break;
      case 3:
      case 25:
        if (ctx.h->focus != nodeId) return false;
        break;
      case 4:
      case 5:
        if (!tagIs(ctx, n, "a") || !hasAttr(ctx, n, "href")) return false;
        break;
      case 6:
        if (n->siblingIndex != 1) return false;
        break;
      case 7:
        if (n->siblingIndex != n->siblingCount) return false;
        break;
      case 8:
        if (n->siblingCount != 1) return false;
        break;
      case 9:
        if (n->typeIndex != 1) return false;
        break;
      case 10:
        if (n->typeIndex != n->typeCount) return false;
        break;
      case 11:
        if (!matchNth(na, nb, n->siblingIndex)) return false;
        break;
      case 12:
        if (!matchNth(na, nb, n->typeIndex)) return false;
        break;
      case 13: {  // not
        int r = matchArgList(ctx, nodeId, arg, argLen, depth + 1);
        if (r != 0) { if (r < 0) ctx.unknown = true; return false; }
        break;
      }
      case 14:
      case 15: {  // is / where
        int r = matchArgList(ctx, nodeId, arg, argLen, depth + 1);
        if (r != 1) { if (r < 0) ctx.unknown = true; return false; }
        break;
      }
      case 16: {  // has
        if (!matchHas(ctx, nodeId, arg, argLen, depth + 1)) return false;
        break;
      }
      case 17: {
        if (n->parent == NONE) return false;
        const AuroraDomNode* p = nodeAt(ctx, n->parent);
        if (!p || p->nodeType != 9) return false;
        break;
      }
      case 18:  // empty
        if (!n->empty) return false;
        break;
      case 19: {  // checked
        if (!tagIs(ctx, n, "input") && !tagIs(ctx, n, "option")) return false;
        bool isChecked = (n->checked == 1) || (n->checked == 2 && hasAttr(ctx, n, "checked"));
        if (!isChecked) return false;
        break;
      }
      case 20:
        if (!hasAttr(ctx, n, "disabled")) return false;
        break;
      case 21:
        if (hasAttr(ctx, n, "disabled")) return false;
        if (!tagIs(ctx, n, "input") && !tagIs(ctx, n, "button") && !tagIs(ctx, n, "select") &&
            !tagIs(ctx, n, "textarea") && !tagIs(ctx, n, "option") && !tagIs(ctx, n, "fieldset")) {
          return false;
        }
        break;
      case 22:
        if (!hasAttr(ctx, n, "required")) return false;
        break;
      case 23:
        if (hasAttr(ctx, n, "required")) return false;
        break;
      case 24:
        if (!tagIs(ctx, n, "a") && !tagIs(ctx, n, "area")) return false;
        if (!hasAttr(ctx, n, "href")) return false;
        break;
      case 26: {  // focus-within
        uint32_t cur = ctx.h->focus;
        while (cur != NONE && cur != nodeId) {
          const AuroraDomNode* cn = nodeAt(ctx, cur);
          if (!cn) return false;
          cur = cn->parent;
        }
        if (cur != nodeId) return false;
        break;
      }
      default:
        ctx.unknown = true;
        return false;
    }
  }

  return true;
}

// 从 parts[idx] 开始向左匹配（节点已按最右部分定位）
bool matchSelectorFrom(const Ctx& ctx, uint32_t nodeId, const SelIndex& si, int32_t idx,
                       const uint8_t* s, uint32_t depth) {
  if (depth > MAX_DEPTH * 2) { ctx.unknown = true; return false; }
  const AuroraDomNode* node = nodeAt(ctx, nodeId);
  if (!node || node->nodeType != 1) return false;

  const Part& part = si.parts[idx];
  if (!matchCompound(ctx, nodeId, s, part.start, part.end, depth)) return false;
  if (idx == 0) return true;

  uint8_t comb = part.comb;
  if (comb == 2) {  // >
    uint32_t parent = node->parent;
    if (parent == NONE) return false;
    const AuroraDomNode* pn = nodeAt(ctx, parent);
    if (!pn || pn->nodeType != 1) return false;
    return matchSelectorFrom(ctx, parent, si, idx - 1, s, depth + 1);
  }
  if (comb == 3) {  // +
    uint32_t prev = prevElement(ctx, nodeId);
    if (prev == NONE) return false;
    return matchSelectorFrom(ctx, prev, si, idx - 1, s, depth + 1);
  }
  if (comb == 4) {  // ~
    for (uint32_t prev = prevElement(ctx, nodeId); prev != NONE; prev = prevElement(ctx, prev)) {
      if (matchSelectorFrom(ctx, prev, si, idx - 1, s, depth + 1)) return true;
    }
    return false;
  }
  // 后代
  for (uint32_t parent = node->parent; parent != NONE;) {
    const AuroraDomNode* pn = nodeAt(ctx, parent);
    if (!pn || pn->nodeType != 1) break;
    if (matchSelectorFrom(ctx, parent, si, idx - 1, s, depth + 1)) return true;
    parent = pn->parent;
  }
  return false;
}

bool matchSelectorRecord(const Ctx& ctx, uint32_t nodeId, const uint8_t* s, uint32_t n,
                         uint32_t depth) {
  SelIndex si;
  if (!indexOne(s, n, &si)) { ctx.unknown = true; return false; }
  return matchSelectorFrom(ctx, nodeId, si, (int32_t)si.count - 1, s, depth);
}

/* ---------------- 参数选择器列表 ---------------- */

// 返回值：-1 无法判定 0 未命中 1 命中 2 列表为空
int matchArgList(const Ctx& ctx, uint32_t nodeId, const uint8_t* arg, uint32_t argLen,
                 uint32_t depth) {
  if (depth > MAX_DEPTH) { ctx.unknown = true; return -1; }
  if (!arg || argLen == 0) return 2;

  uint32_t mark = g_scratchPos;
  if (g_scratchPos + 1024 > SCRATCH_CAP) { ctx.unknown = true; return -1; }
  uint32_t cap = SCRATCH_CAP - g_scratchPos;
  uint8_t* dst = g_scratch + g_scratchPos;
  uint32_t written = aurora_selector_parse((uint32_t)(uintptr_t)arg, argLen,
                                           (uint32_t)(uintptr_t)dst, cap);
  if (written == 0) { ctx.unknown = true; return -1; }

  uint32_t count = rd32(dst);
  if (count == 0) { g_scratchPos = mark; return 2; }

  int result = 0;
  uint32_t p = 4;
  for (uint32_t i = 0; i < count; i++) {
    uint32_t recLen = recordLength(dst + p, written - p);
    if (recLen == 0) { ctx.unknown = true; result = -1; break; }
    if (matchSelectorRecord(ctx, nodeId, dst + p, recLen, depth + 1)) {
      result = 1;
      break;
    }
    p += recLen;
  }

  g_scratchPos = mark;
  return result;
}

/* ---------------- :has() ---------------- */

bool isCombChar(char c) { return c == '>' || c == '+' || c == '~'; }

uint8_t combCode(char c) {
  if (c == '>') return 2;
  if (c == '+') return 3;
  return 4;
}

// 从前向相对选择器匹配：从 el 出发按组合子逐层过滤
bool matchRelative(const Ctx& ctx, uint32_t el, const uint8_t* s, uint32_t n, uint8_t comb0,
                   uint32_t depth) {
  SelIndex si;
  if (!indexOne(s, n, &si)) { ctx.unknown = true; return false; }

  uint32_t a[MAX_CAND];
  uint32_t b[MAX_CAND];
  uint32_t count = 1;
  a[0] = el;

  for (uint32_t i = 0; i < si.count; i++) {
    uint8_t comb = (i == 0) ? comb0 : si.parts[i].comb;
    uint32_t next = 0;
    uint32_t start = si.parts[i].start;
    uint32_t end = si.parts[i].end;

    for (uint32_t k = 0; k < count; k++) {
      uint32_t from = a[k];
      const AuroraDomNode* fn = nodeAt(ctx, from);
      if (!fn) continue;

      if (comb == 2) {  // 子元素
        for (uint32_t c = fn->firstChild; c != NONE;) {
          const AuroraDomNode* cn = nodeAt(ctx, c);
          if (!cn) break;
          if (cn->nodeType == 1 && matchCompound(ctx, c, s, start, end, depth)) {
            if (next >= MAX_CAND) { ctx.unknown = true; return false; }
            b[next++] = c;
          }
          c = cn->nextSibling;
        }
      } else if (comb == 3) {  // 相邻兄弟
        uint32_t sib = nextElement(ctx, from);
        if (sib != NONE && matchCompound(ctx, sib, s, start, end, depth)) {
          if (next >= MAX_CAND) { ctx.unknown = true; return false; }
          b[next++] = sib;
        }
      } else if (comb == 4) {  // 后续兄弟
        for (uint32_t sib = nextElement(ctx, from); sib != NONE; sib = nextElement(ctx, sib)) {
          if (matchCompound(ctx, sib, s, start, end, depth)) {
            if (next >= MAX_CAND) { ctx.unknown = true; return false; }
            b[next++] = sib;
          }
        }
      } else {  // 后代
        uint32_t stack[MAX_STACK];
        uint32_t sp = 0;
        if (fn->firstChild != NONE) stack[sp++] = fn->firstChild;
        while (sp) {
          uint32_t cur = stack[--sp];
          const AuroraDomNode* cn = nodeAt(ctx, cur);
          if (!cn) break;
          if (cn->nextSibling != NONE) {
            if (sp >= MAX_STACK) { ctx.unknown = true; return false; }
            stack[sp++] = cn->nextSibling;
          }
          if (cn->firstChild != NONE) {
            if (sp >= MAX_STACK) { ctx.unknown = true; return false; }
            stack[sp++] = cn->firstChild;
          }
          if (cn->nodeType == 1 && matchCompound(ctx, cur, s, start, end, depth)) {
            if (next >= MAX_CAND) { ctx.unknown = true; return false; }
            b[next++] = cur;
          }
        }
      }
    }

    count = next;
    if (count == 0) return false;
    for (uint32_t k = 0; k < count; k++) a[k] = b[k];
  }

  return count > 0;
}

bool matchHas(const Ctx& ctx, uint32_t nodeId, const uint8_t* arg, uint32_t argLen,
              uint32_t depth) {
  if (depth > MAX_DEPTH) { ctx.unknown = true; return false; }
  if (!arg || argLen == 0) return false;

  uint32_t start = 0;
  int d = 0;
  for (uint32_t i = 0; i <= argLen; i++) {
    bool atEnd = (i == argLen);
    if (!atEnd) {
      char c = (char)arg[i];
      if (c == '(' || c == '[') { d++; continue; }
      if (c == ')' || c == ']') { if (d > 0) d--; continue; }
      if (c != ',' || d != 0) continue;
    }

    uint32_t a = start;
    uint32_t b = i;
    while (a < b && isSpace((char)arg[a])) a++;
    while (b > a && isSpace((char)arg[b - 1])) b--;
    start = i + 1;
    if (a >= b) { if (atEnd) break; continue; }

    uint8_t comb0 = 1;
    if (isCombChar((char)arg[a])) {
      comb0 = combCode((char)arg[a]);
      a++;
      while (a < b && isSpace((char)arg[a])) a++;
    }
    if (a >= b) { if (atEnd) break; continue; }

    uint32_t mark = g_scratchPos;
    if (g_scratchPos + 1024 > SCRATCH_CAP) { ctx.unknown = true; return false; }
    uint32_t cap = SCRATCH_CAP - g_scratchPos;
    uint8_t* dst = g_scratch + g_scratchPos;
    uint32_t written = aurora_selector_parse((uint32_t)(uintptr_t)(arg + a), b - a,
                                             (uint32_t)(uintptr_t)dst, cap);
    if (written == 0) { ctx.unknown = true; g_scratchPos = mark; return false; }

    bool hit = false;
    uint32_t count = rd32(dst);
    if (count > 0) {
      uint32_t recLen = recordLength(dst + 4, written - 4);
      if (recLen == 0) {
        ctx.unknown = true;
      } else if (matchRelative(ctx, nodeId, dst + 4, recLen, comb0, depth + 1)) {
        hit = true;
      }
    }
    g_scratchPos = mark;
    if (ctx.unknown) return false;
    if (hit) return true;
    if (atEnd) break;
  }

  return false;
}

}  // namespace

extern "C" {

int aurora_match_ready(void) {
  return 1;
}

uint32_t aurora_selector_matches(uint32_t domPtr, uint32_t nodeId, uint32_t selPtr) {
  Ctx ctx;
  ctx.base = (const uint8_t*)(uintptr_t)domPtr;
  ctx.h = (const AuroraDomHeader*)(uintptr_t)domPtr;
  ctx.unknown = false;

  if (!ctx.h || ctx.h->nodeCount == 0 || nodeId >= ctx.h->nodeCount) return 0;

  g_scratchPos = 0;
  bool hit = matchSelectorRecord(ctx, nodeId, (const uint8_t*)(uintptr_t)selPtr, REC_LIMIT, 0);
  if (ctx.unknown) return UNKNOWN;
  return hit ? 1 : 0;
}

}  // extern "C"
