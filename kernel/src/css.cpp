#include "aurora_css.h"

// P1a：CSS 规则与声明解析的 C++ 实现。
// 语义与 js/css-parser.js 逐条对齐（含 order 分配与规则丢弃的行为），
// 选择器解析与媒体求值暂不在此实现。

namespace {

/* ---------------- 基础工具 ---------------- */

inline bool isSpace(uint8_t c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f';
}

inline uint8_t toLower(uint8_t c) {
  return (c >= 'A' && c <= 'Z') ? (uint8_t)(c + 32) : c;
}

inline bool isWordChar(uint8_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
         (c >= '0' && c <= '9') || c == '_' || c == '-';
}

inline bool equalsIgnoreCase(const uint8_t* s, uint32_t n, const char* lit, uint32_t litLen) {
  if (n != litLen) return false;
  for (uint32_t i = 0; i < litLen; i++) {
    if (toLower(s[i]) != (uint8_t)lit[i]) return false;
  }
  return true;
}

inline bool startsWithIgnoreCase(const uint8_t* s, uint32_t n, const char* lit, uint32_t litLen) {
  if (n < litLen) return false;
  for (uint32_t i = 0; i < litLen; i++) {
    if (toLower(s[i]) != (uint8_t)lit[i]) return false;
  }
  return true;
}

struct Span {
  uint32_t a;  // 起始（含）
  uint32_t b;  // 结束（不含）
};

inline Span trimSpan(const uint8_t* s, Span r) {
  while (r.a < r.b && isSpace(s[r.a])) r.a++;
  while (r.b > r.a && isSpace(s[r.b - 1])) r.b--;
  return r;
}

/* ---------------- 输出缓冲 ---------------- */

struct Out {
  uint8_t* p;
  uint32_t cap;
  uint32_t pos;
  bool ovf;

  void u8(uint8_t v) {
    if (pos + 1 > cap) { ovf = true; return; }
    p[pos++] = v;
  }
  void u16(uint16_t v) {
    if (pos + 2 > cap) { ovf = true; return; }
    p[pos] = (uint8_t)(v & 0xFF);
    p[pos + 1] = (uint8_t)((v >> 8) & 0xFF);
    pos += 2;
  }
  void u32(uint32_t v) {
    if (pos + 4 > cap) { ovf = true; return; }
    p[pos] = (uint8_t)(v & 0xFF);
    p[pos + 1] = (uint8_t)((v >> 8) & 0xFF);
    p[pos + 2] = (uint8_t)((v >> 16) & 0xFF);
    p[pos + 3] = (uint8_t)((v >> 24) & 0xFF);
    pos += 4;
  }
  void bytes(const uint8_t* s, uint32_t n) {
    if (pos + n > cap) { ovf = true; return; }
    for (uint32_t i = 0; i < n; i++) p[pos + i] = s[i];
    pos += n;
  }
  void patchU32(uint32_t at, uint32_t v) {
    if (at + 4 > cap) return;
    p[at] = (uint8_t)(v & 0xFF);
    p[at + 1] = (uint8_t)((v >> 8) & 0xFF);
    p[at + 2] = (uint8_t)((v >> 16) & 0xFF);
    p[at + 3] = (uint8_t)((v >> 24) & 0xFF);
  }
};

// 写字符串前先做容量检查；不足时置溢出标记
bool pos_guard(Out& o, uint32_t n) {
  if (o.pos + n > o.cap) { o.ovf = true; return false; }
  return true;
}

void writeStr(Out& o, const uint8_t* s, uint32_t n, bool lower) {
  o.u32(n);
  if (o.ovf) return;
  if (pos_guard(o, n)) {
    for (uint32_t i = 0; i < n; i++) o.p[o.pos + i] = lower ? toLower(s[i]) : s[i];
    o.pos += n;
  }
}

/* ---------------- 扫描器（与 JS 版逐条对齐） ---------------- */

// 从 from 开始寻找顶层终止字符；返回 -1 表示未找到
int findTopLevel(const uint8_t* s, uint32_t n, uint32_t from, const char* targets) {
  char quote = 0;
  int paren = 0;
  int bracket = 0;
  for (uint32_t i = from; i < n; i++) {
    uint8_t ch = s[i];
    if (quote) {
      if (ch == '\\') { i++; continue; }
      if (ch == (uint8_t)quote) quote = 0;
      continue;
    }
    if (ch == '"' || ch == '\'') { quote = (char)ch; continue; }
    if (ch == '(') { paren++; continue; }
    if (ch == ')') { if (paren > 0) paren--; continue; }
    if (ch == '[') { bracket++; continue; }
    if (ch == ']') { if (bracket > 0) bracket--; continue; }
    if (paren == 0 && bracket == 0) {
      for (const char* t = targets; *t; t++) {
        if (ch == (uint8_t)*t) return (int)i;
      }
    }
  }
  return -1;
}

// 读取 { } 块内容：content 为 [brace+1, close)，end 为块后位置
void readBlock(const uint8_t* s, uint32_t n, uint32_t braceIndex, Span* content, uint32_t* endPos) {
  int depth = 0;
  char quote = 0;
  int paren = 0;
  for (uint32_t i = braceIndex; i < n; i++) {
    uint8_t ch = s[i];
    if (quote) {
      if (ch == '\\') { i++; continue; }
      if (ch == (uint8_t)quote) quote = 0;
      continue;
    }
    if (ch == '"' || ch == '\'') { quote = (char)ch; continue; }
    if (ch == '(') { paren++; continue; }
    if (ch == ')') { if (paren > 0) paren--; continue; }
    if (ch == '{') { depth++; continue; }
    if (ch == '}') {
      depth--;
      if (depth == 0) {
        content->a = braceIndex + 1;
        content->b = i;
        *endPos = i + 1;
        return;
      }
    }
  }
  content->a = braceIndex + 1;
  content->b = n;
  *endPos = n;
}

// 去注释：与 JS 的 /\/\*[\s\S]*?\*\//g 等价（非贪婪；未闭合的注释原样保留）
uint32_t stripComments(const uint8_t* s, uint32_t n, uint8_t* dst) {
  uint32_t w = 0;
  uint32_t i = 0;
  while (i < n) {
    if (s[i] == '/' && i + 1 < n && s[i + 1] == '*') {
      uint32_t j = i + 2;
      bool closed = false;
      while (j + 1 < n) {
        if (s[j] == '*' && s[j + 1] == '/') { j += 2; closed = true; break; }
        j++;
      }
      if (closed) { i = j; continue; }
    }
    dst[w++] = s[i++];
  }
  return w;
}

/* ---------------- 声明解析 ---------------- */

// 检测并剥离结尾的 !important（等价 /!\s*important\s*$/i + trim）
bool stripImportant(const uint8_t* s, Span* range) {
  uint32_t b = range->b;
  while (b > range->a && isSpace(s[b - 1])) b--;
  const char* word = "important";
  if (b - range->a < 9) return false;
  for (uint32_t k = 0; k < 9; k++) {
    if (toLower(s[b - 9 + k]) != (uint8_t)word[k]) return false;
  }
  uint32_t j = b - 9;
  while (j > range->a && isSpace(s[j - 1])) j--;
  if (j == range->a || s[j - 1] != '!') return false;
  Span v = trimSpan(s, Span{ range->a, j - 1 });
  range->b = v.b;
  return true;
}

// 写声明列表：u32 count + 每条声明
uint32_t writeDecls(const uint8_t* s, uint32_t n, Span span, Out& o) {
  uint32_t posCount = o.pos;
  o.u32(0);
  uint32_t count = 0;

  uint32_t segStart = span.a;
  char quote = 0;
  int paren = 0;
  int bracket = 0;

  for (uint32_t i = span.a; i <= span.b; i++) {
    bool atEnd = (i == span.b);
    if (!atEnd) {
      uint8_t ch = s[i];
      if (quote) {
        if (ch == '\\') { i++; continue; }
        if (ch == (uint8_t)quote) quote = 0;
        continue;
      }
      if (ch == '"' || ch == '\'') { quote = (char)ch; continue; }
      if (ch == '(') { paren++; continue; }
      if (ch == ')') { if (paren > 0) paren--; continue; }
      if (ch == '[') { bracket++; continue; }
      if (ch == ']') { if (bracket > 0) bracket--; continue; }
      if (!(paren == 0 && bracket == 0 && ch == ';')) continue;
    }

    Span part = trimSpan(s, Span{ segStart, i });
    if (i < span.b) segStart = i + 1;
    if (part.a >= part.b) continue;

    int colon = findTopLevel(s, part.b, part.a, ":");
    if (colon < 0) continue;

    Span prop = trimSpan(s, Span{ part.a, (uint32_t)colon });
    Span value = trimSpan(s, Span{ (uint32_t)colon + 1, part.b });
    if (prop.a >= prop.b || value.a >= value.b) continue;

    bool important = stripImportant(s, &value);
    if (value.a >= value.b) continue;

    writeStr(o, s + prop.a, prop.b - prop.a, true);
    writeStr(o, s + value.a, value.b - value.a, false);
    o.u8(important ? 1 : 0);
    count++;
  }

  o.patchU32(posCount, count);
  return count;
}

/* ---------------- 规则解析 ---------------- */

uint32_t emitRules(const uint8_t* t, uint32_t n, uint32_t baseOrder, uint32_t* orderOut, Out& o);

// 写一条普通规则的头（type/flags/order/aLen+bytes/declCount 由调用方补）
void writeRuleHead(Out& o, uint8_t type, uint32_t order, const uint8_t* a, uint32_t aLen) {
  o.u8(type);
  o.u8(0);
  o.u16(0);
  o.u32(order);
  writeStr(o, a, aLen, false);
}

// keyframe 子项不经过选择器解析；偏移的有效性由公共 JS 解码层验证。
uint32_t emitKeyframes(const uint8_t* t, uint32_t n, Out& o) {
  uint32_t count = 0, i = 0, guard = 0;
  while (i < n && guard++ < 20000) {
    int brace = findTopLevel(t, n, i, "{;");
    if (brace < 0) break;
    if (t[brace] == ';') { i = (uint32_t)brace + 1; continue; }
    Span offsets = trimSpan(t, Span{ i, (uint32_t)brace });
    Span block;
    uint32_t end = 0;
    readBlock(t, n, (uint32_t)brace, &block, &end);
    i = end;
    if (offsets.a == offsets.b) continue;
    writeRuleHead(o, 4, count, t + offsets.a, offsets.b - offsets.a);
    writeDecls(t, n, block, o);
    o.u32(0);
    count++;
  }
  return count;
}

uint32_t emitRules(const uint8_t* t, uint32_t n, uint32_t baseOrder, uint32_t* orderOut, Out& o) {
  uint32_t order = baseOrder;
  uint32_t count = 0;
  uint32_t i = 0;
  uint32_t guard = 0;

  while (i < n && guard++ < 20000) {
    while (i < n && isSpace(t[i])) i++;
    if (i >= n) break;

    if (t[i] == '@') {
      int semi = findTopLevel(t, n, i, ";{");
      if (semi < 0) break;
      uint32_t semiPos = (uint32_t)semi;
      if (t[semiPos] == ';') { i = semiPos + 1; continue; }

      Span block;
      uint32_t endPos = 0;
      readBlock(t, n, semiPos, &block, &endPos);
      uint32_t next = endPos;

      // 提取 @name（等价 /^@([\w-]+)/）
      Span prelude = trimSpan(t, Span{ i, semiPos });
      uint32_t nameStart = prelude.a + 1;
      uint32_t nameEnd = nameStart;
      while (nameEnd < prelude.b && isWordChar(t[nameEnd])) nameEnd++;
      const uint8_t* name = t + nameStart;
      uint32_t nameLen = nameEnd - nameStart;

      i = next;

      if (equalsIgnoreCase(name, nameLen, "media", 5)) {
        // 查询串：去掉前缀 @media 与后续空白
        Span q = prelude;
        if (startsWithIgnoreCase(t + q.a, q.b - q.a, "@media", 6)) {
          q.a += 6;
          while (q.a < q.b && isSpace(t[q.a])) q.a++;
        }
        q = trimSpan(t, q);

        writeRuleHead(o, 1, order, t + q.a, q.b - q.a);
        o.u32(0);  // declCount
        uint32_t posChild = o.pos;
        o.u32(0);  // childCount 占位
        // 子规则从同一个 order 起点开始（与 JS 一致）
        uint32_t childOrder = order;
        uint32_t childCount = emitRules(t + block.a, block.b - block.a, childOrder, &childOrder, o);
        o.patchU32(posChild, childCount);
        count++;
        order++;
      } else if (equalsIgnoreCase(name, nameLen, "supports", 8) ||
                 equalsIgnoreCase(name, nameLen, "layer", 5)) {
        // 条件/图层视为成立：子规则平铺到当前层
        uint32_t localOrder = order;
        uint32_t inner = emitRules(t + block.a, block.b - block.a, localOrder, &localOrder, o);
        order += inner;  // 与 JS 的 order += inner.length 一致
        count += inner;
      } else if (equalsIgnoreCase(name, nameLen, "keyframes", 9) ||
                 equalsIgnoreCase(name, nameLen, "-webkit-keyframes", 17)) {
        Span animationName = trimSpan(t, Span{ nameEnd, prelude.b });
        if (animationName.b > animationName.a + 1 &&
            (t[animationName.a] == '\'' || t[animationName.a] == '"') &&
            t[animationName.a] == t[animationName.b - 1]) {
          animationName.a++; animationName.b--;
        }
        if (animationName.a < animationName.b) {
          writeRuleHead(o, 3, order++, t + animationName.a, animationName.b - animationName.a);
          o.u32(0);
          uint32_t posChild = o.pos;
          o.u32(0);
          uint32_t childCount = emitKeyframes(t + block.a, block.b - block.a, o);
          o.patchU32(posChild, childCount);
          count++;
        }
      } else if (equalsIgnoreCase(name, nameLen, "font-face", 9)) {
        uint32_t savePos = o.pos;
        bool saveOvf = o.ovf;
        writeRuleHead(o, 2, order, t, 0);
        uint32_t dc = writeDecls(t, n, block, o);
        o.u32(0);  // childCount
        if (dc == 0) {
          o.pos = savePos;
          o.ovf = saveOvf;
        } else {
          count++;
          order++;
        }
      }
      continue;
    }

    int brace = findTopLevel(t, n, i, "{;");
    if (brace < 0) break;
    uint32_t bracePos = (uint32_t)brace;
    if (t[bracePos] == ';') { i = bracePos + 1; continue; }

    Span sel = trimSpan(t, Span{ i, bracePos });
    Span block;
    uint32_t endPos = 0;
    readBlock(t, n, bracePos, &block, &endPos);
    i = endPos;

    if (sel.a >= sel.b) continue;

    uint32_t savePos = o.pos;
    bool saveOvf = o.ovf;
    writeRuleHead(o, 0, order, t + sel.a, sel.b - sel.a);
    uint32_t dc = writeDecls(t, n, block, o);
    o.u32(0);  // childCount
    if (dc == 0) {
      // 无声明：丢弃规则但保留 order 自增（与 JS 一致）
      o.pos = savePos;
      o.ovf = saveOvf;
      order++;
      continue;
    }
    count++;
    order++;
  }

  *orderOut = order;
  return count;
}

}  // namespace

extern "C" {

int aurora_css_ready(void) {
  return 1;
}

uint32_t aurora_css_capabilities(void) {
  return 1;  // bit 0: @keyframes + keyframe 子规则
}

// wasm-ld 定义的堆起点：位于静态数据与栈之后，JS 从这里放输入/输出缓冲区
extern unsigned char __heap_base;

uint32_t aurora_mem_base(void) {
  return (uint32_t)(uintptr_t)&__heap_base;
}

uint32_t aurora_css_parse(uint32_t cssPtr, uint32_t cssLen,
                          uint32_t outPtr, uint32_t outCap) {
  const uint8_t* src = (const uint8_t*)(uintptr_t)cssPtr;
  // 去注释文本写在输入区紧随其后的 cssLen 字节内（由 JS 预留）
  uint8_t* tmp = (uint8_t*)(uintptr_t)(cssPtr + cssLen);
  uint32_t len = stripComments(src, cssLen, tmp);

  Out o;
  o.p = (uint8_t*)(uintptr_t)outPtr;
  o.cap = outCap;
  o.pos = 0;
  o.ovf = false;

  uint32_t posCount = o.pos;
  o.u32(0);
  uint32_t order = 0;
  uint32_t count = emitRules(tmp, len, 0, &order, o);
  o.patchU32(posCount, count);

  if (o.ovf) return 0;
  return o.pos;
}

uint32_t aurora_css_parse_declarations(uint32_t txtPtr, uint32_t txtLen,
                                       uint32_t outPtr, uint32_t outCap) {
  const uint8_t* src = (const uint8_t*)(uintptr_t)txtPtr;
  uint8_t* tmp = (uint8_t*)(uintptr_t)(txtPtr + txtLen);
  uint32_t len = stripComments(src, txtLen, tmp);

  Out o;
  o.p = (uint8_t*)(uintptr_t)outPtr;
  o.cap = outCap;
  o.pos = 0;
  o.ovf = false;

  writeDecls(tmp, len, Span{ 0, len }, o);
  if (o.ovf) return 0;
  return o.pos;
}

}  // extern "C"
