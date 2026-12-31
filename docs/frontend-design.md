# u-bot 前端页面设计规范

本规范约束 `web/` 运维控制台所有页面的新增与改版，适用于任何 AI 编程助手与开发者。技术栈：React + TypeScript + Vite + Tailwind CSS v4 + Radix + lucide-react。页面统一使用 `ds-*` 设计令牌与 `components/ui/*`，禁止新增旧版 `styles.css` 语义类。

本规范来自 2026-12-30 运行总览页的实战迭代（PR #31–#34）：一屏布局、图表卡片重做、缩放降级、动效补齐与字体去 AI 味。每条规则背后都有一次真实踩坑，改页面前先通读，交付时逐项对照验收。

## 0. 配色约束（最高优先级）

- 未经项目负责人明确要求，**不改任何色值 token**（`web/src/styles/index.css` 的 `--ds-*` / `--brand-*` 等）。只改布局、图表形态、字体与动效；提交前用 diff 确认无色值增删。
- 四套品牌色板为翡翠绿（默认）、绣球蓝、海蓝青、钴蓝，名称用单色名，不用双色名。危险色 `#DC2626` 在四套色板中锁定不变。
- **语义色跟随主题（2026-12-31 负责人要求）**：除危险红外，不许再有写死的语义色。成功/已完成/已验签用 `--safe`（+`-soft`/`-border`/`-text`），取当前色板的品牌深色；安全拦截/待审批/警告/风险用 `--caution`（同后缀），取当前色板最深色，统计条再叠 `.bar-caution-striped` 斜纹；总览拦截图表用 `--chart-sec-fill`，与 `--caution` 同值。这三组 token 只许在四个 `[data-palette]` 块里逐套定义，禁止回到 `:root` 写固定绿（旧 `#15803D`）/固定琥珀（旧 `#D97706`）——切海蓝青后审计页仍绿黄就是这么来的。旧 `styles.css` 的 ok/warn/plane 徽章同样引 token，不写 hex。
- 危险红保留范围：执行故障、拒绝、未通过校验、KillSwitch 危险操作与急停横幅、表单错误。已完成（品牌深色实心）vs 安全拦截（最深色+斜纹）vs 执行故障（红）靠明度/纹理/文字标签三重区分，灰度下也能分；状态不能只靠颜色区分，必须带文字标签。语义文字色在各自 soft 底上对比度 ≥4.5:1（四套已验算 4.76–12.17:1）。

## 1. 布局

### 1.1 一屏完整 + 高度门槛降级

- 仪表盘类页面在桌面常用分辨率（1920×1080、1440×900）一屏完整、零纵向滚动：行高按比例弹性分配，图表填满剩余空间。
- 一屏锁定必须同时看宽和高：仅视口宽 ≥1280px **且高 ≥890px** 时启用（运行总览用自定义变体 `overview-fit`）。只看宽度会在浏览器放大（125%/150%）或矮屏时把卡片内容压穿重叠。
- 高度不足时降级为自然文档流滚动：卡片保持内容最小高度（如 176px 地板），图表回归自然高度，绝不重叠、绝不截断。
- 媒体查询用区间语法（`@media (width >= 1280px) and (height >= 890px)` / `(width < 1280px), (height < 890px)`），避免 `889px/890px` 在小数 CSS 像素下留 1px 空档。

### 1.2 横幅不挤压卡片

- 顶部告警/报错横幅（KillSwitch 横幅、错误横幅）出现时，页面平滑滚动，不把卡片挤出边框。
- 布局容器用 `min-h-dvh` 而非 `h-dvh`；网格行轨道带内容地板（如 `grid-rows-[auto_minmax(210px,1fr)_auto_minmax(265px,1.15fr)]`），不允许 `minmax(0, …)` 把行高压到内容地板以下。

### 1.3 同排卡片与图表盒统一

- 同排卡片等宽等高；图表本体装进**完全相同尺寸的盒子**等比填满，上下边距、与标题/页脚距离一致。只统一容器高度不算统一——量测像素差 ≤1px 才算数，交付时报量测数字。
- 不等宽列（如 5/4/3）会让同排图表视觉大小不一；需要统一时先改等宽。

### 1.4 数量可变的内容

- 列表类卡片（插件、技能等数量可变）内部滚动限高（细滚动条、键盘可聚焦），不撑高同排卡片；十几项时同排卡片高度不变。
- 侧边栏危险操作（如 KillSwitch）用 `mt-auto` 沉底固定，不悬在中间。
- 统计行/页脚加 `min-w-0` / `truncate` / 可换行，截断值补 `title`；列数切换按卡片宽度判断（容器查询），不按视口宽度误判。

### 1.5 结构去 AI 味

- 先扁平化结构：删嵌套卡片和多余边框，内容落版用间距分组；元素间距 16–24px、区块间距 32–48px，选一套刻度严格遵守，全部元素对齐网格。
- 嵌套圆角同心：内圆角 = 外圆角 − 间距。阴影分两层（环境光 + 直射光）。
- 空、稀疏、密集、错误四种状态都要设计；骨架屏与最终内容同形，不用文字「加载中」占位。

### 1.6 动手前先查参考 + 留白是缺陷（2026-12-30 项目负责人 standing rule）

开发或改造任何页面前，先查以下参考资源里有没有合适的组件/布局/动效方法，再动手，并在 PR 描述里说明参考了什么、采用/不采用及原因。借鉴模式不复制受限代码，无新依赖优先。

- 外部资源：Emil Kowalski《AI Skills for UI》(https://aiforui.dev/skills)、taste-skill (https://github.com/Leonxlnx/taste-skill)、Kobra (https://kobra.systems/components)、affectUI (https://www.affectui.com/components / https://github.com/flohoeller/affectui)、Kokonut UI (https://kokonutui.com/docs)；2026-12-30 新增 8 资源（@neropursue 帖）：Transitions.dev（UI 过渡+动效 skill）、BoardUI（仪表盘/Agent 设计系统）、60fps.design（真实 App 交互拆解）、Bencho（微交互调参）、Landdding（落地页画廊）、HorizonX（UI kits/shader/mockup）、affectUI（Agent 就绪组件）、Inspora（视觉精选档案），见负责人空间「UI 动效空间」新卡组。
- 项目负责人的空间：「UI 动效空间」（10 个动效库演示与缓动系统）、「网页设计灵感收藏」、「页面设计示范」。
- 本规范与已合并页面的共享件（滑动筛选、骨架屏、刷新按钮、中文枚举映射、主从布局）。

留白要求：全宽不等于内容拉满后大片空白，中间/右侧留白过多是缺陷。按信息密度组织：列表+详情常驻主从（选中项详情/正文常驻右栏）、卡片网格填满、元数据多列排布、描述限宽只用于正文段落不用于整行。列表行要塞满名称/描述/状态/标签，详情区用元数据网格+正文填满剩余宽度。交付截图自查空白占比；参考资源的画廊式容器（居中窄栏、两列大卡）不要照抄，只借组件与节奏。

## 2. 图表选型

### 2.1 同一视觉家族

- 同排图表同一视觉家族：线宽、圆头、动画节奏统一。运行总览的弧线家族：半圆仪表盘（审计分布）、三层同心弧线环（审批三权覆盖）、四枚迷你进度环（资产验签/健康/技能/样本）。
- 独立比例**不要**用分段环形图（会被误读为占比构成），每项一枚小环，中心百分比、下方标签。
- 竖柱/横条与弧线家族混排显廉价，避免；选型时先想数据语义（构成/覆盖/独立比例/趋势），再选形态。
- 图例顺序与图形弧段顺序一致；图例与左侧信息栏不重复、不拥挤。

### 2.2 SVG 禁止非等比拉伸

- 禁止固定 `viewBox` + `preserveAspectRatio="none"` 绝对填满容器：容器比例与 viewBox 不一致时非等比拉伸，图表文字会被压扁。
- 按容器实测像素 1:1 生成坐标（`ResizeObserver` 测宽高，viewBox 即像素尺寸，`scaleX = scaleY = 1`）。轴标签 ≥11px，callout 标题 12px 级。
- 折线揭示用 `clip-path`，不用 `pathLength=1` + `dasharray`（非等比缩放下线条会截断 18–31%）；弧线生长用真实用户单位的 `dashoffset`，不用 `pathLength` 归一化。
- 图表盒高度用 `min-h` 而非定高 `h-[116px]`，左栏内容内在高超过盒高时不溢出。

## 3. 动效

- **全页补齐，不留死角**：每个图表都有入场动效（生长/错峰淡入），不出现「只有几个图表有动效」。核心数字用 `@number-flow/react` 逐位滚动，数据不可用时显示「—」不滚动；不用千分位逗号（`useGrouping: false`）。
- **每张卡片都有进场动效**（2026-12-31 负责人要求）：五页所有卡片统一 `motion-card-in`——950ms ease-out、16px 上移 + 0.985 微缩放 + 4px 模糊淡入（借 Magic UI blur-fade / tailwindcss-motion 错峰模式，纯 CSS 无新依赖），80ms 错峰（统计卡 0–240ms、主栏卡续 320/400ms，总览八卡 0–560ms），延迟统一经 `staggerStyle()` 注入；fill backwards 不留 transform 残留，稳定 key 保证刷新不重播；`prefers-reduced-motion` 下延迟一并归零，卡片不空白隐藏。
- 节奏统一：900–1100ms、ease-out 家族（`--ease-out: cubic-bezier(0.22,1,0.36,1)` 等 token），错峰约 80ms。只动画 `transform`/`opacity`/明确属性，永不用 `transition: all`；唯一例外是 `motion-card-in` 进场的 `filter: blur()`（950ms 内离屏光栅化，含 SVG 图表卡同播时绘制开销高于纯合成动画，已知并接受）。
- **动效必须明显可感知**，三个常见坑：
  1. 数据异步到达时元素才挂载、直接终态出现——元素常驻挂载，空态先绘制首帧，双 `requestAnimationFrame` 后再触发到目标值。
  2. `transition` 写在 SVG 属性（如 `width`）上不动画——写在 CSS 属性上。
  3. 幅度太小/太快看不见——刻度 pop、条生长要有足够幅度和时长；零值条也要有底轨扫光等可见入场。
- 数据刷新（15 秒自动刷新）平滑过渡，不重播整段入场、不闪烁。刷新按钮状态机（按下压缩→转圈→对勾/抖动）用独立计时器，自动刷新或窗口聚焦打断时不能卡死在「已更新」。
- 尊重 `prefers-reduced-motion` 并给降级；动画可被用户输入打断；入场 `fill: backwards` 不挡 hover。
- 验证动效要截**动画中途**的图证明进行中，不只看终态。

## 4. 字体与文案

### 4.1 字阶系统

- 页标题/卡标题/核心数字/标签/辅助/轴标签的尺寸-字重-字距-行高成系统分级。参考运行总览：页标题 18px、卡标题 13px 深色 semibold（不用灰色小字）、核心数字 28–30px semibold、标签 12px、辅助 11.5px、轴标签 11px。核心数字必须显著大于正文，同号是模板指纹。
- 全局字体（2026-12-31 负责人要求，按空间「UI 动效空间」实际字体移植）：标题/品牌/核心数字用自托管 Space Grotesk（`--font-display`，600/700），代码与等宽标签用自托管 JetBrains Mono（`--font-mono`，400/500/600），均经 `@fontsource` 打包、不用 CDN，离线渲染一致；正文用系统 UI 栈（`--font-sans`）。中文用自托管思源黑体可变版 `Noto Sans SC Variable`（2026-12-31 负责人要求换中文字体；`@fontsource-variable/noto-sans-sc`，OFL-1.1 允许商用/子集/再分发，unicode-range 分片按需下载、`font-display: swap`、字重 100–900 使 400/500/600/700 精确映射），在字体栈里只排在纯拉丁字体（Segoe UI/Helvetica Neue/Roboto）之后，`ui-sans-serif`/`system-ui`/`-apple-system` 与 PingFang/微软雅黑 UI 都必须排在它后面——这些系统关键字在中文 Windows/macOS 会解析为雅黑 UI/PingFang 并带完整中文覆盖，排前面会遮蔽思源黑体、造成标题正文两套中文字体混排（PR #41 审查）。分片加载失败时才回退系统中文。标题中文同理（Space Grotesk 之后即思源黑体）。选型排除：阿里巴巴普惠体/MiSans/鸿蒙黑体均禁止拆分/改编字体文件（子集化即改编）且限制单独再分发，不适合自托管分片；思源黑体是唯一许可干净的候选。只引简体分片（`web/src/styles/noto-sans-sc.css` 由 `web/scripts/generate-noto-sans-sc-css.mjs` 从包内 index.css 过滤生成、URL 走包路径供 Vite 解析，排除 4.7 MB 的 extra 生僻字分片，生僻字回退系统中文；依赖锁定精确版本，升级包后跑 `npm run gen:noto-sans-sc` 重新生成）。代价：构建产物多约 4.4 MB 分片 + 约 100 KB CSS（浏览器只下载页面用到的分片，单片约 45–76 KB），npm 包约 11 MB。数字默认 `tabular-nums`（body 全局），与单位用不换行空格绑定；行内等宽代码按 `0.9em` 校准；多行说明限宽 `40ic–44ic` 加 `text-pretty`。新增依赖后本机先 `git pull`，再在 `web/` 里 `npm install`。
- 灰阶层级合并：相近灰只留一级，辅助文案不堆叠小灰字；优先用亲密性间距替代多余分隔线。
- 页眉统一（2026-12-31 负责人反馈总览页眉比其他页矮、标题显得小）：五页（运行总览/审批中心/审计回放/插件中心/技能库）页眉必须用共享组件 `web/src/components/PageHeader.tsx`，不许各页自写 class。规格：栏高 min-h 53px（右侧控件 h-8 + 上下 py-2.5 + 底边框）、左右 px-4 sm:px-5、白底加底 hairline；标题 18px semibold leading-tight tracking -0.02em；副标题 12px leading 1.6 `text-ds-ink-secondary`，与标题 gap-x-3；右侧操作控件高度统一 h-8（超高会撑栏、破坏一致）。运行总览一屏模式也不许压缩页眉（旧 `overview-fit:py-1` 已删）；页眉增高挤掉的空间从网格/卡片密度补偿（短视口 890–960px 高时 fit 密度再降一档，见 `index.css`），不许把页眉压回去或缩小标题。

### 4.2 文案去 AI 味

- 清除模板指纹：装饰性英文 mono 标签、✦ 符号、英文公式行（如 `COMPLETED/(COMPLETED+FAILED)`）、`Advisory Only` / `ExecutionToken` / `DENIED` 等英文术语改中文表述。必要术语保留时排版降级，不做装饰。
- 文案说人话：运维语言简短具体，如「被策略拦下的不算故障」「拦下的是保护，跑挂的才是故障」。不写模板腔说明句，不编造数据含义。
- 主动语态、动作导向；按钮写具体动作；错误信息指出路（哪里错、怎么修）。

## 5. 交付验证

改完页面必须逐项验证并在 PR 描述中报告，缺项要明说未验证：

1. **构建与单测**：`npm run build`（tsc + vite）与前端单测全部通过。
2. **截图**：无头 Chrome + 模拟数据渲染 1920×1080、1440×900、390 手机三档，逐项目检无重叠/截断/压扁；动效另截动画中途一帧。
3. **量测数字**：一屏场景纵向滚动为 0；同排图表盒像素尺寸相等（报数字）；卡片溢出 `scrollHeight - clientHeight = 0`。
4. **压力场景**：十几项列表、极端数值、空数据、KillSwitch + 报错双横幅、125%/150% 缩放等效视口（1536×864 / 1280×720）降级滚动且排版完整。
5. **配色 diff**：确认无色值 token 增删（除非任务明确要求改色）。
6. **流程**：代码改动走分支 + PR，不直接合并；负责人确认后再合并。新增依赖必须在交付说明中提醒本机先 `npm install` 再 `npm run dev`，并写清在 `web/` 目录执行。

## 6. 品味打磨（2026-12-30 学习外部资源后增补）

来源：Emil Kowalski《AI Skills for UI》(https://aiforui.dev/skills)、taste-skill (https://github.com/Leonxlnx/taste-skill，MIT)、Kobra Input OTP (https://kobra.systems/components/input-otp)、affectUI (https://www.affectui.com/components / https://github.com/flohoeller/affectui，MIT)、Kokonut UI (https://kokonutui.com/docs)；2026-12-30 新增 8 资源（@neropursue 帖）：Transitions.dev（UI 过渡+动效 skill）、BoardUI（仪表盘/Agent 设计系统）、60fps.design（真实 App 交互拆解）、Bencho（微交互调参）、Landdding（落地页画廊）、HorizonX（UI kits/shader/mockup）、affectUI（Agent 就绪组件）、Inspora（视觉精选档案），见负责人空间「UI 动效空间」新卡组。只借鉴设计方法与交互模式；复用代码须先确认许可证兼容，不整段复制受限代码，引入新依赖须克制并说明。

- **先写第一句话再排版**（taste-skill）：页面先用一句话说清「谁在这里决定什么」，布局服务这句话。统计区形态不设默认（2026-12-31 负责人拍板）：四卡平铺、合并汇总带都不是默认模板。每次设计先查负责人资源与空间（UI 动效空间 / 网页设计灵感收藏 / 页面设计示范 + 负责人给的组件链接），再按本页信息结构选形态——指标互相独立、需并排比较时可用等宽卡平铺；有主次/构成关系时可用汇总带（一个主数字 + 构成条）；也可采用参考中更合适的形态。交付说明参考了什么、为何选此形态。无论哪种，数字不得互相重叠，信息密度与层级同时解决。
- **选中态必须一眼可见**（Kobra 的滑动 ring、affectUI Card 选中填充）：列表选中行用品牌色浅底 + 内描边 + 左侧风险条加宽 + 箭头出现，只换一层浅灰底等于没选中。hover 要有方向性反馈（条加宽、箭头滑入），焦点环用 inset 不被裁剪。
- **页签用滑动指示器**（Kokonut Swipe Tabs / Emil Choreograph）：指示块实测位置平移+变宽（300ms ease-out），不要每个页签各自闪现背景。
- **切换内容要编排**（Emil Choreograph）：主从布局切换详情时内容 380ms 淡入上移落位，不硬切；构成条/进度段从左生长入场。
- **审批类组件借鉴 affectUI Approval Card / Agent Trail**：风险徽章带前导圆点、批准/拒绝带键盘快捷键（A/R，J/K 移动选择，弹窗打开或输入时禁用）并在按钮上标 kbd 芯片；详情加「轨迹」时间线（申请提交 → 等你批复/已批复），把时间字段从元数据表里解放出来讲故事。
- **代码块按 affectUI Code Block**：标题行带字段数与复制按钮，内部滚动用细滚动条；元数据表紧凑排布，不拉伸填满高度制造大片空行。
- **克制边界**：Kokonut 的粒子按钮、滑动确认、背景特效，Kobra 的 OTP 本体，affectUI 的玻璃/拟真组件不适合运维审批场景，不引入；动效服务于状态感知，不为炫技堆组件。
- **审计链路执行过程可视化**（affectUI Agent Trail / Agent Lanes / Trace Waterfall / Critical Path、Kokonut AI Plan 的 rail、Kobra 状态编排）：时间线抽屉顶部先给一句结论（哪步故障/被拦/全部走完 + 总耗时 + 最慢一步），再给三权分层泳道轨迹——决策/控制/执行各一条泳道，节点按发生时间定位、状态图标编码（完成✓/拦截盾/故障✕/进行中转圈），点节点跳到对应步骤卡；每步卡内加瀑布耗时条（位置=链路占比、长度=到下一步间隔），父子步骤按深度缩进，拦截与故障整卡高亮。span 只有 created_at 时，耗时用「到下一步的间隔」表达，不编造单步时长。节点逐个错峰落位、耗时条生长入场，尊重 reduced-motion。
- **技能库页密度**（affectUI Agent Inbox/Memory Panel 列表+详情、Resizable 分栏、Code Block；Kokonut Swipe Tabs/Empty State；UI 动效空间 SmoothUI 滑动页签、tailwindcss-motion 错峰、interior 按钮状态、dl 元数据段；taste-skill 密度与无死格）：左索引列表右详情常驻，选中即在右栏看元数据多列网格，正文按需加载填满右栏，不再行内展开占左半留右空。
- **插件中心页密度**（affectUI Agent Inbox/Tool Call Card、BoardUI 仪表盘四卡、Transitions.dev 动效节奏）：左插件索引右详情常驻，验签筛选滑动指示器，未通过校验红色标出不藏；详情元数据四列网格 + 哈希/域名/密钥双栏 + 工具表 + 页内测试区全部收进右栏内部滚动，一屏不拉长。验签徽章用品牌色随色板走（`--safe` 已改为色板派生，见 §0；技能页同理）；统计卡加载/失败时副文案同步显示状态，不留正常态文案误导。
