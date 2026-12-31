// 设计规范自动检查：docs/frontend-design.md 中可静态判定的规则。
// 纯源码扫描，不渲染。误报处理原则：收窄规则或写明豁免理由，不许整条删掉蒙混过关。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const WEB_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(WEB_ROOT, "src");

function walk(dir, exts) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path, exts));
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(path);
  }
  return out.sort();
}

const rel = (path) => relative(WEB_ROOT, path).replaceAll("\\", "/");
const read = (path) => readFileSync(path, "utf8");

// 去注释，避免注释里引用反例（如「禁止 preserveAspectRatio="none"」）被误报。
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/.*$/gm, "$1");
}

function lineOf(code, index) {
  return code.slice(0, index).split("\n").length;
}

// 收集违规：{file, line, detail}，断言时整表打印，方便一次修完。
function collect(files, check) {
  const violations = [];
  for (const file of files) {
    const raw = read(file);
    check(rel(file), raw, stripComments(raw), violations);
  }
  return violations;
}

function assertClean(violations, hint) {
  assert.deepEqual(
    violations.map((v) => `${v.file}:${v.line} ${v.detail}`),
    [],
    hint,
  );
}

// 提取字符串字面量（单/双引号与模板字符串的静态部分）。
function stringLiterals(code) {
  const out = [];
  const re = /"([^"\\\n]*(?:\\.[^"\\\n]*)*)"|'([^'\\\n]*(?:\\.[^'\\\n]*)*)'|`([^`\\]*(?:\\.[^`\\]*)*)`/g;
  for (const m of code.matchAll(re)) {
    out.push({ text: m[1] ?? m[2] ?? m[3] ?? "", index: m.index });
  }
  return out;
}

const tsFiles = walk(SRC, [".ts", ".tsx"]);
const tsxFiles = walk(SRC, [".tsx"]);
const cssFiles = walk(SRC, [".css"]);
const INDEX_CSS = join(SRC, "styles/index.css");

describe("§0 配色：颜色只许来自 token", () => {
  it("组件/逻辑代码的字符串里不许硬编码 hex / rgb() / hsl()", () => {
    // 豁免 src/lib/palette.ts：色板切换器的色块数据，镜像 index.css 的
    // token 值供 UI 展示，不是样式来源。危险红 #DC2626 不豁免：
    // 样式必须引 var(--danger)，否则切主题/改 token 时会漏改；
    // JSX 文案里提及色值（如「故障红 #DC2626 全主题锁定」）不是字符串，不误报。
    const files = tsFiles.filter((f) => rel(f) !== "src/lib/palette.ts");
    const violations = collect(files, (file, _raw, code, out) => {
      for (const lit of stringLiterals(code)) {
        const m = lit.text.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/);
        if (m) out.push({ file, line: lineOf(code, lit.index), detail: `硬编码颜色 ${m[0]}，改用 var(--*) token 或 ds-* 类` });
      }
    });
    assertClean(violations, "硬编码颜色绕过了配色 token（frontend-design.md §0）");
  });

  it("index.css 的 hex 只许出现在自定义属性（token）定义里", () => {
    const code = stripComments(read(INDEX_CSS));
    const violations = [];
    code.split("\n").forEach((line, i) => {
      if (/#[0-9a-fA-F]{3,8}\b/.test(line) && !/^\s*--[\w-]+\s*:/.test(line)) {
        violations.push({ file: "src/styles/index.css", line: i + 1, detail: `token 定义外的 hex：${line.trim()}` });
      }
    });
    assertClean(violations, "index.css 非 token 处出现 hex（frontend-design.md §0）");
  });

  it("旧版 styles.css 的 hex 只许减少不许增加（棘轮）", () => {
    // styles.css 是存量遗留（规范禁止新增其语义类）；基线为 2026-12-31
    // 实测 39 处。清理时把基线下调，禁止上调来放行新硬编码。
    const BASELINE = 39;
    const count = (stripComments(read(join(SRC, "styles.css"))).match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length;
    assert.ok(count <= BASELINE, `styles.css hex ${count} 处 > 基线 ${BASELINE}：新颜色走 token，不要往遗留文件里加`);
  });

  it("固定琥珀 #D97706 全站禁用（语义色必须跟随色板）", () => {
    const violations = collect([...tsFiles, ...cssFiles], (file, _raw, code, out) => {
      for (const m of code.matchAll(/#d97706\b/gi)) {
        out.push({ file, line: lineOf(code, m.index), detail: "旧固定琥珀 #D97706，改用 --caution 系列 token" });
      }
    });
    assertClean(violations, "固定语义色回归（frontend-design.md §0）");
  });
});

// 解析 CSS 规则块：返回 [{selector, body, index}]，@media/@supports 递归，@keyframes 跳过。
function cssRules(code, offset = 0) {
  const rules = [];
  let i = 0;
  while (i < code.length) {
    const open = code.indexOf("{", i);
    if (open === -1) break;
    const selector = code.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < code.length && depth > 0) {
      if (code[j] === "{") depth += 1;
      else if (code[j] === "}") depth -= 1;
      j += 1;
    }
    const body = code.slice(open + 1, j - 1);
    if (/^@(media|supports|layer)\b/.test(selector)) {
      rules.push(...cssRules(body, offset + open + 1));
    } else if (!selector.startsWith("@keyframes")) {
      rules.push({ selector, body, index: offset + i });
    }
    i = j;
  }
  return rules;
}

describe("§0 语义色跟随主题 / 危险红锁定", () => {
  const code = stripComments(read(INDEX_CSS));
  const rules = cssRules(code);
  const defsOf = (rule) => [...rule.body.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]);

  it("--safe/--caution/--chart-sec-fill 只许在 [data-palette] 块定义", () => {
    const violations = [];
    for (const rule of rules) {
      if (rule.selector.includes("[data-palette")) continue;
      for (const name of defsOf(rule)) {
        if (/^--(safe|caution)(-|$)/.test(name) || name === "--chart-sec-fill") {
          violations.push({
            file: "src/styles/index.css",
            line: lineOf(code, rule.index),
            detail: `${name} 定义在非色板块「${rule.selector.replace(/\s+/g, " ")}」，切色板不会跟随`,
          });
        }
      }
    }
    assertClean(violations, "语义色回到 :root 固定值（frontend-design.md §0）");
  });

  it("四套色板各自完整定义 --safe 与 --caution", () => {
    const palettes = rules.filter((r) => /\[data-palette="[\w-]+"\]\s*$/.test(r.selector.replace(/\s+/g, " ")));
    assert.equal(palettes.length, 4, `应有 4 个色板块，实测 ${palettes.length}`);
    for (const rule of palettes) {
      const defs = defsOf(rule);
      for (const required of ["--safe", "--caution", "--chart-sec-fill"]) {
        assert.ok(defs.includes(required), `${rule.selector.replace(/\s+/g, " ")} 缺 ${required}`);
      }
    }
  });

  it("--danger 只许在无色板的 :root 定义，色板块不许覆盖", () => {
    const violations = [];
    for (const rule of rules) {
      const isPlainRoot = rule.selector.replace(/\s+/g, "") === ":root";
      for (const name of defsOf(rule)) {
        if (/^--danger(-|$)/.test(name) && !isPlainRoot) {
          violations.push({
            file: "src/styles/index.css",
            line: lineOf(code, rule.index),
            detail: `${name} 定义在「${rule.selector.replace(/\s+/g, " ")}」，危险红必须全主题锁定`,
          });
        }
      }
    }
    assertClean(violations, "危险红被色板覆盖（frontend-design.md §0）");
  });
});

describe("§4.2 文案去 AI 味：英文术语不进 UI 文案", () => {
  it("Advisory Only / ExecutionToken / ✦ 不出现在 UI 文案（字符串或 JSX 文本）", () => {
    const banned = /Advisory Only|ExecutionToken|✦/;
    const violations = collect(tsxFiles, (file, _raw, code, out) => {
      for (const lit of stringLiterals(code)) {
        if (banned.test(lit.text)) {
          out.push({ file, line: lineOf(code, lit.index), detail: `UI 文案含禁用词：${lit.text.slice(0, 60)}` });
        }
      }
      for (const m of code.matchAll(/>([^<>{}]+)</g)) {
        if (banned.test(m[1])) {
          out.push({ file, line: lineOf(code, m.index), detail: `JSX 文本含禁用词：${m[1].trim().slice(0, 60)}` });
        }
      }
    });
    assertClean(violations, "英文术语改中文表述（frontend-design.md §4.2）");
  });

  it("中文文案里不许夹英文状态枚举（DENIED/PENDING/COMPLETED/FAILED）", () => {
    // 枚举值本身在逻辑代码里合法；只查「同一字符串里既有中文又有枚举词」
    // 的文案。URL 查询参数（?status=FAILED）不是文案，先剔除。
    const violations = collect(tsxFiles, (file, _raw, code, out) => {
      for (const lit of stringLiterals(code)) {
        const text = lit.text.replace(/[?&]status=[A-Z_]+/g, "");
        if (/[\u4e00-\u9fff]/.test(text) && /\b(PENDING|DENIED|COMPLETED|FAILED)\b/.test(text)) {
          out.push({ file, line: lineOf(code, lit.index), detail: `中文文案夹英文枚举：${text.slice(0, 60)}` });
        }
      }
    });
    assertClean(violations, "状态枚举改中文标签（frontend-design.md §4.2）");
  });
});

describe("§4.1 字体：只走 --font-* token、自托管不用 CDN", () => {
  it("CSS font-family 必须引 var(--font-*)（@font-face 定义除外）", () => {
    const violations = collect(cssFiles, (file, _raw, code, out) => {
      for (const rule of cssRules(code)) {
        if (rule.selector.startsWith("@font-face")) continue;
        for (const m of rule.body.matchAll(/font-family\s*:\s*([^;]+);/g)) {
          if (!m[1].trim().startsWith("var(--font-")) {
            out.push({ file, line: lineOf(code, rule.index), detail: `font-family 硬编码：${m[1].trim().slice(0, 60)}` });
          }
        }
      }
    });
    assertClean(violations, "字体硬编码绕过 --font-* token（frontend-design.md §4.1）");
  });

  it("TSX 内联 fontFamily 必须引 var(--font-*)，禁用任意值字体类", () => {
    const violations = collect(tsxFiles, (file, _raw, code, out) => {
      for (const m of code.matchAll(/fontFamily\s*:\s*["'`]([^"'`]+)["'`]/g)) {
        if (!m[1].includes("var(--font-")) {
          out.push({ file, line: lineOf(code, m.index), detail: `内联 fontFamily 硬编码：${m[1]}` });
        }
      }
      for (const m of code.matchAll(/font-\[[^\]]+\]/g)) {
        out.push({ file, line: lineOf(code, m.index), detail: `任意值字体类 ${m[0]}，改用 font-sans/font-display/font-mono` });
      }
    });
    assertClean(violations, "字体硬编码绕过 --font-* token（frontend-design.md §4.1）");
  });

  it("禁用 CDN 字体与外部样式引用（离线渲染一致）", () => {
    const files = [...tsFiles, ...cssFiles, join(WEB_ROOT, "index.html")];
    const violations = collect(files, (file, raw, _code, out) => {
      for (const m of raw.matchAll(/fonts\.googleapis\.com|fonts\.gstatic\.com|@import\s+(?:url\()?\s*["']https?:\/\/|<link[^>]+href=["']https?:\/\//g)) {
        out.push({ file, line: lineOf(raw, m.index), detail: `外部字体/样式引用：${m[0].slice(0, 60)}` });
      }
    });
    assertClean(violations, "字体必须自托管（frontend-design.md §4.1）");
  });
});

describe("§3 动效：不用 transition: all，五页卡片都有进场动效", () => {
  it("禁用 transition: all 与 transition-all 类", () => {
    const violations = collect([...tsFiles, ...cssFiles], (file, _raw, code, out) => {
      for (const m of code.matchAll(/transition(?:-property)?\s*:\s*all\b|\btransition-all\b/g)) {
        out.push({ file, line: lineOf(code, m.index), detail: "transition: all 只动画明确属性（transform/opacity 等）" });
      }
    });
    assertClean(violations, "transition: all 禁用（frontend-design.md §3）");
  });

  it("五页都用 motion-card-in + staggerStyle，Login 页豁免", () => {
    const pages = ["OverviewPage", "ApprovalsPage", "AuditTracesPage", "PluginsPage", "SkillsPage"];
    for (const page of pages) {
      const code = stripComments(read(join(SRC, `pages/${page}.tsx`)));
      assert.ok(code.includes("motion-card-in"), `${page} 未用 motion-card-in，卡片无进场动效`);
      assert.ok(code.includes("staggerStyle("), `${page} 未用 staggerStyle() 注入错峰延迟`);
    }
  });

  it(".motion-card-in 为 950ms 且有 prefers-reduced-motion 降级", () => {
    const code = stripComments(read(INDEX_CSS));
    assert.match(code, /\.motion-card-in\s*\{[^}]*950ms/, ".motion-card-in 应为 950ms ease-out（§3）");
    assert.ok(code.includes("@media (prefers-reduced-motion: reduce)"), "缺 prefers-reduced-motion 降级（§3）");
  });

  it("NumberFlow 核心数字不用千分位逗号（useGrouping: false）", () => {
    const violations = collect(tsxFiles, (file, _raw, code, out) => {
      for (const m of code.matchAll(/<NumberFlow\b[\s\S]*?\/>/g)) {
        if (!/useGrouping:\s*false/.test(m[0])) {
          out.push({ file, line: lineOf(code, m.index), detail: "NumberFlow 缺 format={{ useGrouping: false }}" });
        }
      }
    });
    assertClean(violations, "核心数字不用千分位逗号（frontend-design.md §3）");
  });
});

describe("§4.1 页眉统一：五页必须用共享 PageHeader", () => {
  it("五页都 import 并使用 PageHeader，不许各页自写页眉", () => {
    const pages = ["OverviewPage", "ApprovalsPage", "AuditTracesPage", "PluginsPage", "SkillsPage"];
    for (const page of pages) {
      const code = stripComments(read(join(SRC, `pages/${page}.tsx`)));
      assert.ok(code.includes("<PageHeader"), `${page} 未用共享 PageHeader（frontend-design.md §4.1 页眉统一）`);
    }
  });
});

describe("§2.2 SVG 禁止非等比拉伸", () => {
  it('preserveAspectRatio="none" 只许配实测像素的动态 viewBox', () => {
    // 现存两处（趋势图/波形图）viewBox 由 ResizeObserver 实测尺寸生成，
    // 1:1 不拉伸，合规；固定 viewBox + "none" 才会压扁文字，禁止。
    const violations = collect(tsxFiles, (file, _raw, code, out) => {
      for (const m of code.matchAll(/<svg\b[^>]*>/g)) {
        if (!/preserveAspectRatio\s*=\s*["']none["']/.test(m[0])) continue;
        if (!/viewBox\s*=\s*\{`[^`]*\$\{/.test(m[0])) {
          out.push({ file, line: lineOf(code, m.index), detail: '固定 viewBox + preserveAspectRatio="none" 会非等比拉伸文字' });
        }
      }
    });
    assertClean(violations, "SVG 非等比拉伸（frontend-design.md §2.2）");
  });

  it("禁用 pathLength 归一化（折线/弧线动画用真实用户单位）", () => {
    const violations = collect(tsxFiles, (file, _raw, code, out) => {
      for (const m of code.matchAll(/\bpathLength\s*=/g)) {
        out.push({ file, line: lineOf(code, m.index), detail: "pathLength 归一化在非等比缩放下会截断线条" });
      }
    });
    assertClean(violations, "pathLength 禁用（frontend-design.md §2.2）");
  });
});
