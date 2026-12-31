// ==================== 完整用户使用手册（融合版 A+C：总分折叠结构 + 高频场景入口 + 关键词搜索跳转 + 单一数据源同步各页 ❓ 浮窗） ====================
(function () {
  const MANUAL_HOT_KEYWORDS = [
    "本地 AI", "封面墙", "年度报告", "导入同步", "豆瓣查分", "滑动评分", "无评分", "出版社",
    "纸卡叠栈", "未链接关联", "永久卡", "双链颜色", "闪念", "备份恢复", "回收站", "更新提醒"
  ];

  const MANUAL_SCENARIOS = [
    {
      icon: "📥",
      title: "导入微信读书与同步最新",
      desc: "填密钥、顶栏一键同步、官方时间校准与自动清理示例",
      targetSec: "sec-settings",
      targetItem: "item-sync-weread"
    },
    {
      icon: "🔍",
      title: "批量查豆瓣分 & 标暂无评分",
      desc: "ISBN 优先自动查分、显示出版社与评分人数、批量补全",
      targetSec: "sec-shelf",
      targetItem: "item-shelf-douban"
    },
    {
      icon: "⭐",
      title: "给书打分 & 管理微信自动分",
      desc: "4~10 分实时滑块、蓝标手动 vs 紫虚线微信评、按来源筛选",
      targetSec: "sec-shelf",
      targetItem: "item-shelf-rating"
    },
    {
      icon: "🎲",
      title: "每天 5 分钟消化书摘",
      desc: "今日轻目标、5 个固定用途标签与「仅看带想法」高优筛选",
      targetSec: "sec-review",
      targetItem: "item-review-tags"
    },
    {
      icon: "🧬",
      title: "挂入已有卡 vs 提炼新永久卡",
      desc: "一卡一观点、衍生雏形卡、双链颜色含义与自动涌现主题卡",
      targetSec: "sec-vault",
      targetItem: "item-vault-editor"
    },
    {
      icon: "💾",
      title: "防丢备份、换手机合并与回收站",
      desc: "7 天自动快照、JSON 智能增量合并、Obsidian 导出与无损恢复",
      targetSec: "sec-settings",
      targetItem: "item-backup-layers"
    }
  ];

  const MANUAL_SECTIONS = [
    {
      id: "sec-global",
      short: "1. 全局总览与顶栏",
      title: "一、App 整体玩法与全局常驻按键",
      overview: "这个应用把「微信读书书架管理 + 年度统计」与「卢曼卡片笔记盒」合二为一。整体遵循 4 步极简闭环：① 导入微信读书 → ② 在「随机回顾」用 5 个固定标签 1 秒分流书摘 → ③ 好句子「📎 挂入」或「🧬 提炼」为自己的永久卡 → ④ 用双链、主题索引与图谱把跨书观点织成网。底部 3 个大栏目分别负责「日常消化」「管书统计」「沉淀知识网络」。",
      groups: [
        {
          id: "grp-global-flow",
          title: "🚀 新手 4 步闭环（先看整体）",
          defaultOpen: true,
          intro: "不需要一次整理完所有历史划线，每天 5 分钟按这 4 步滚动即可。",
          items: [
            {
              id: "item-flow-4steps",
              btn: "① 导入 → ② 分流 → ③ 写卡 → ④ 成网",
              how: "先在设置里同步微信读书，再每天刷 3~5 条随机书摘。",
              why: "打破「划线按书名堆着、合上书就忘」的痛点，让不同时期读过的书持续发生连接。",
              keywords: "新手 入门 闭环 流程 卢曼 卡片法 怎么用 总体"
            },
            {
              id: "item-global-tabs",
              btn: "底部 3 大导航栏（随机回顾 / 书架与年度 / 卡片笔记盒）",
              how: "点击底部图标直接切换主栏目（为防误触，跨底栏不做滑动切换）。",
              why: "「🎲 随机回顾」是每日入口，「📚 书架与年度」管书与统计，「🗂️ 卢曼卡片笔记盒」沉淀长期知识。",
              keywords: "底栏 导航 切换 栏目 随机回顾 书架 卡片盒"
            }
          ]
        },
        {
          id: "grp-global-bars",
          title: "🧭 顶栏常驻、悬浮按钮与更新提醒",
          defaultOpen: false,
          intro: "无论在哪个页面，顶部栏与右下角都随时可点。",
          items: [
            {
              id: "item-top-help",
              btn: "❓ 当前页说明（左上角标题旁）",
              how: "点击任意页面标题旁的低调 ❓ 按钮。",
              why: "立刻弹出当前所在页面的专属速查说明，并可一键跳到完整手册对应章节。",
              keywords: "问号 帮助 提示 说明 手册"
            },
            {
              id: "item-top-sync",
              btn: "🔄 导入最新（顶栏右上）",
              how: "配置好微信读书密钥后随时点击，同步时顶栏会展开实时进度条（可随时点「停止」）。",
              why: "一键增量同步最新书架进度、每本书阅读时长、新划线/想法（按微信官方时间校准）与官方累计阅读时长；每天首次打开也会自动检测并弹窗询问。",
              keywords: "同步 导入 微信读书 进度 条 更新 每日 自动检测"
            },
            {
              id: "item-top-feedback",
              btn: "💬 反馈（顶栏右上）",
              how: "随时点击打开内置反馈弹窗填写建议或异常。",
              why: "不用跳出应用就能直接提交使用问题或改进想法。",
              keywords: "反馈 建议 bug 问题"
            },
            {
              id: "item-top-settings",
              btn: "⚙️ 设置（顶栏右上）",
              how: "点击打开「同步导入 / 备份恢复 / 偏好工具」三合一设置窗；右上角亮小红点表示有新版待更新。",
              why: "集中管理密钥、备份、回收站、标签、自动保存偏好与版本更新检查。",
              keywords: "设置 红点 偏好 配置"
            },
            {
              id: "item-fab-fleeting",
              btn: "+ 闪念（右下角蓝色悬浮按钮）",
              how: "随时点击弹出快捷输入窗，写下脑海中的瞬时灵感并保存。",
              why: "灵感存入卡片盒右上角的「📝 草稿箱」，不打断当前阅读，每周集中整理或转正为永久卡。",
              keywords: "闪念 灵感 悬浮按钮 草稿箱 随手记"
            },
            {
              id: "item-app-update",
              btn: "✨ 新版本更新提醒浮条（底部自动出现）",
              how: "线上发布新版本后页面底部自动浮现，点「🔄 立即更新」自动清旧缓存并刷新，点「稍后」本次不再打扰（设置按钮保留红点）。",
              why: "确保手机端第一时间用上新功能，更新过程绝不丢失任何本地笔记与书单数据。",
              keywords: "更新 新版本 提醒 浮条 缓存 刷新 版本号"
            }
          ]
        }
      ]
    },
    {
      id: "sec-review",
      short: "2. 随机回顾与重温",
      title: "二、🎲 随机回顾（每日消化书摘与重温卡片）",
      overview: "这是每天打开应用的默认首页。顶部大图标切换「📖 消化新书摘」与「🧬 重温永久卡」（页面空白处左右滑动也能切）。核心思想是低阻力微习惯：每天只需处理 5 条书摘或写 1 张永久卡就完成今日轻目标，看到没共鸣的果断断舍离。",
      groups: [
        {
          id: "grp-review-digest",
          title: "📖 消化新书摘：今日目标、筛选与双卡碰撞",
          defaultOpen: true,
          intro: "系统优先推「未整理且带个人想法」及标过「💡 洞察/观点」的高价值书摘。",
          items: [
            {
              id: "item-review-habit",
              btn: "今日轻目标进度条（页面顶部）",
              how: "无需手动勾选，打标签、点阅读随记、挂入或提炼永久卡都会自动计入进度。",
              why: "每天消化 5 条书摘或写 1 张永久卡即达标，下方实时显示本周沉淀卡片与双链数，替代清不完的待办焦虑。",
              keywords: "轻目标 进度条 习惯 打卡 统计 本周"
            },
            {
              id: "item-review-filter",
              btn: "横向筛选条（💭 仅看带想法 / 选书 / 标签状态 / 🎲 换一批）",
              how: "点开筛选条件或点「🎲 换一批」刷新当前抽屉。",
              why: "导入几千条历史书摘时，先勾选「💭 仅看带个人想法」能立刻筛出当年最打动你的高含金量句子。",
              keywords: "筛选 想法 换一批 抽卡 历史书摘"
            },
            {
              id: "item-review-collision",
              btn: "⚡ 双卡碰撞",
              how: "点击随机抽出两张跨书或同主题卡片并排对照，想到联系后点一键生成新永久卡。",
              why: "主动问自己「两者有何共同点、反例或因果关系」，最容易碰撞出原创洞察。",
              keywords: "双卡碰撞 碰撞 灵感 跨书 关联"
            }
          ]
        },
        {
          id: "grp-review-tags",
          title: "🏷️ 书摘 5 个固定用途标签 & 卡片动作键",
          defaultOpen: false,
          intro: "书摘只保留 5 个最纯粹的用途标签（自定义主题词留给永久卡），刷卡时凭直觉 1 秒点选即自动保存。",
          items: [
            {
              id: "item-review-tags",
              btn: "5 个用途标签：💡 洞察/观点 · 🚀 方法/实践 · 📚 知识/事实 · ✨ 金句/文采 · 🔇 阅读随记",
              how: "单击书摘下方任意标签即自动保存；点「🔇 阅读随记」还会自动跳到下一张。",
              why: "💡 洞察/观点会自动推到随机池和待转化最前；🚀 留行动技巧；📚 留理论事实当论据；✨ 纯欣赏不制造待转化焦虑；🔇 移出随机池与推荐（原书详情页依然完整保留）。",
              keywords: "标签 固定标签 洞察 方法 知识 金句 阅读随记 断舍离 漏斗"
            },
            {
              id: "item-review-attach",
              btn: "📎 挂入（书摘卡片动作键）",
              how: "点击弹出挂入窗，系统自动按主题词和书名推荐相关永久卡，也可输入关键词搜索后勾选挂入。",
              why: "当书摘印证或补充了你已写过的观点时，直接挂入当论据（不必重复新建卡片）；挂入后书摘亮起绿色 🧬 徽章并在随机池自动降权。",
              keywords: "挂入 挂靠 论据 已有永久卡 关联 绿色徽章"
            },
            {
              id: "item-review-extract",
              btn: "🧬 提炼永久卡 / ✏️ 编辑备注（或双击书摘）",
              how: "点「🧬 提炼永久卡」进入永久卡编辑器并置顶原文对照；双击书摘或点编辑按钮可改备注与内容；点书名链接直达该书详情。",
              why: "看到全新核心洞见时，边对照原书划线边用自己的话写成永久卡。",
              keywords: "提炼 永久卡 备注 双击 编辑 原文 书名"
            }
          ]
        },
        {
          id: "grp-review-revisit",
          title: "🧬 重温永久卡（温和间隔复习）",
          defaultOpen: false,
          intro: "结合「连线稀缺度」与「距上次复习天数」加权抽检旧卡片，久远旧卡会自动温和拉回视野。",
          items: [
            {
              id: "item-revisit-actions",
              btn: "✓ 已巩固（过阵子再看） / 🎲 换一张 / ✏️ 编辑",
              how: "读完觉得已掌握点「✓ 已巩固」；想看别的点「🎲 换一张」；想润色或补连双链点「✏️ 编辑」；点下方关联胶囊可在浮窗原地回看。",
              why: "点了「✓ 已巩固」后未来一周内该卡会被大幅降权，避免短期内反复刷到同一张。",
              keywords: "重温 间隔复习 已巩固 换一张 复习 降权"
            }
          ]
        }
      ]
    },
    {
      id: "sec-shelf",
      short: "3. 书架与年度统计",
      title: "三、📚 书架与年度（书单、统计、评分与豆瓣）",
      overview: "这一页把「书架书单」与「年度/月度阅读统计」合二为一。上方年份胶囊选定时间范围（页面空白处左右滑动可切年份），中间统计与独立状态看板随所选年份/月份实时联动，下方单列书卡直接完成打分、跳转查豆瓣与原文直达。",
      groups: [
        {
          id: "grp-shelf-stats",
          title: "📅 年份胶囊与独立状态看板",
          defaultOpen: true,
          intro: "先用年份胶囊定时间，再用状态看板挑书单，层层联动一目了然。",
          items: [
            {
              id: "item-shelf-year",
              btn: "顶部年份/月份胶囊 & 📅 年度阅读分布",
              how: "点击或页内左右滑动切换「全部年份 / 某一年」；点开「📅 年度阅读分布」可展开各年或 12 个月柱图并点选具体月份（选定后胶囊同步显示为该月）。",
              why: "查看全年或单月的读书成果。",
              keywords: "年份 月份 胶囊 年度统计 阅读分布 柱状图 滑动 统计 字数 时长 日均 均分"
            },
            {
              id: "item-shelf-status",
              btn: "4 个独立状态看板（全部在架 / 已读完 / 在读中 / 已弃读）",
              how: "点击任意状态卡片筛选下方书单，再次点「全部在架」恢复（顶部「重置筛选」一键清空全部筛选）。",
              why: "每个年份/月份下都完整可见各状态数量。什么书适合选「已弃读」：读不下去、内容不合预期或不再打算继续读的书均可标记弃读；弃读后会移出「全部在架」避免干扰在读清单，但原有划线与想法 100% 保留、同样支持打「我的评分」并计入均分，日后在详情页可随时恢复为在读或已读完。",
              keywords: "状态看板 全部在架 已读完 在读中 已弃读 弃读 筛选"
            },
            {
              id: "item-shelf-wall",
              btn: "☰ / ⊞ 书架封面墙切换（极简画廊风）",
              how: "点击搜索栏右侧的「☰ / ⊞」按钮即可在「单列详细列表」与「3 列极简封面墙」之间自由切换（自动记住你的偏好）；点任意封面直达单书详情。",
              why: "桌面宽屏自动排布 4~5 列，手机端 3 列纯净书封，左上显示精简状态角标（✓ / 进度% / 弃），右下磨砂评分徽章；缺封面的书自动生成优雅渐变书名封，浏览整年书单更有成就感。",
              keywords: "封面墙 画廊 视图 切换 书封 极简 网格 列表"
            },
            {
              id: "item-shelf-annual-report",
              btn: "📖 年度报告（全屏互动翻页年报 · 导出书签/长图 · AI 润色）",
              how: "点击书架顶栏的「📖 年度报告」进入全屏翻页年报，支持上滑/滚轮/方向键或左上目录跳页、右上切换任意年份；末页可轻点关键词与寄语自定义文案，并一键点「🔖 保存阅读书签」「🖼️ 保存封面墙长图」导出高清 PNG，或点「🤖 AI 深度润色」复制素材发给任意 AI 后粘贴 JSON 渲染更深的思考主线。",
              why: "离线纯本地即时生成你的年度阅读总览、12 个月渐变柱图、阅读时长前十、全年画廊墙、卢曼思考轨迹与跨书隐藏联系；零费用、不上传数据即可一键保存适合发朋友圈/留档的高清阅读书签和全年封面墙长图。",
              keywords: "年度报告 翻页 书签 长图 海报 导出 PNG AI 润色 思考轨迹 跨书联系 年度总结"
            }
          ]
        },
        {
          id: "grp-shelf-rating",
          title: "⭐ 我的评分 & 导入自动评分",
          defaultOpen: false,
          intro: "在读书目不提前打分；已读完和已弃读均支持打「我的评分」，用颜色一眼区分手动分与导入自动评分。",
          items: [
            {
              id: "item-shelf-rating",
              btn: "我的评分按钮：蓝色「我的评分」 / 紫虚线「导入自动评分」",
              how: "点击书卡或详情页评分标签，进行评分。",
              why: "微信读书「推荐 / 一般 / 不行」会自动换算为 8.0 / 6.0 / 4.0（紫虚线标）；点开微调或直接点「确认并保存」即转为蓝标手动评分。",
              keywords: "我的评分 微信评 导入自动评分 自动换算 8 6 4 三态 手动 清空 弃读 滑动条 滑块"
            }
          ]
        },
        {
          id: "grp-shelf-douban",
          title: "🔍 豆瓣评分（ISBN 优先）、批量查分与原文直达",
          defaultOpen: false,
          intro: "全链路优先按 ISBN 查豆瓣与跳转，仅在无 ISBN 或确认 ISBN 查无时才改用书名。",
          items: [
            {
              id: "item-shelf-douban",
              btn: "📱 查豆瓣评分（单本） & 结果浮窗",
              how: "点击书卡或详情页上的绿色「📱 查豆瓣评分」，按 ISBN 优先直接跳转豆瓣 App/网页，切回本页自动弹出豆瓣评分窗，手动进行打分或标记无评分（弹窗内也支持「🔍 自动查分」）。",
              why: "自动查到后页面底部浮窗会展示匹配方式（ISBN/书名）、书名、作者、出版社与评分人数，若本地缺出版社还会顺手自动补全；其中按 ISBN 精准匹配为常规色，非精准（按书名）匹配的评分会以紫色虚线标识提醒核对，点开核对并保存后转为精准状态。",
              keywords: "豆瓣 查豆瓣 自动抓取 ISBN 精准匹配 紫色 浮窗 评分人数 出版社 跳转 无评分 暂无评分"
            },
            {
              id: "item-shelf-douban-batch",
              btn: "🔍 批量查豆瓣（书架顶部批量查分） & 🤖 AI补全",
              how: "点书架顶部「🔍 批量查豆瓣」一键逐本查询全部缺豆瓣分的书（带实时进度条、显示是否 ISBN 精准匹配与「停止」按钮）；也可用旁边的「🤖 AI补全」导出缺字数/缺豆瓣名单发给 AI 后粘贴 JSON 批量补全。",
              why: "批量查豆瓣时：有分自动填分（ISBN 精准匹配显示常规色，非精准书名匹配以紫色显示便于核对）、明确查无评分自动标「暂无评分」、搜不到保持空白不误标。",
              keywords: "批量 批量查豆瓣 进度条 停止 AI补全 JSON 字数 ISBN 精准匹配 紫色"
            },
            {
              id: "item-shelf-publisher",
              btn: "📱 原文直达",
              how: "",
              why: "点一下就能回到微信读书直达原文。",
              keywords: "原文直达 出版社 书卡 微信读书 跳书 译本"
            }
          ]
        },
        {
          id: "grp-shelf-sort",
          title: "↕️ 统一排序按钮与筛选",
          defaultOpen: false,
          intro: "全站（书架、永久卡、主题索引、书摘整理）统一使用带显眼排序图标与升降序徽章的排序按钮。",
          items: [
            {
              id: "item-shelf-sort",
              btn: "统一排序按钮（↑↓ 阅读日期 ↓）",
              how: "点右侧排序按钮展开抽屉，可按「阅读日期 / 编辑时间 / 阅读时长 / 笔记数 / 字数 / 豆瓣评分 / 我的评分 / 书名」排序（每个排序按键均显示当前 ↑/↓ 方向，点一次即按该方向排序，再点一次才切换升降序），下方可按「全部 / 🤖 导入自动评分（有数据时显示） / ☆ 未评分 / ☆ 缺豆瓣」筛选。",
              why: "刚改过评分或书评切「编辑时间 ↓」立刻排最前；「☆ 缺豆瓣」可一键找出所有还没填豆瓣评分的书目。",
              keywords: "排序 编辑时间 阅读日期 阅读时长 豆瓣评分 排序按钮 筛选 缺豆瓣 搜索 倒序 正序"
            }
          ]
        }
      ]
    },
    {
      id: "sec-detail",
      short: "4. 单本书详情页",
      title: "四、📖 单本书详情页（进度、书评与全书划线）",
      overview: "点击任意书卡或书摘来源书名即可进入。这里完整保留该书 100% 的原书划线、想法（含被标为「🔇 阅读随记」的句子）、阅读进度、累计时长与个人书评，也是给书锁死「已读完」和精修书籍信息的地方。",
      groups: [
        {
          id: "grp-detail-all",
          title: "📖 详情页顶部操作、概览与划线区",
          defaultOpen: true,
          intro: "从头部动作条到每条划线，全流程支持直接操作。",
          items: [
            {
              id: "item-detail-finish",
              btn: "✅ 标记已读完（顶部操作条）",
              how: "在读或弃读的书，在详情页顶部点击「✅ 标记已读完」。",
              why: "自动标记为已读完并永久锁定进度为 100%，后续再次同步微信读书或导入文件也不会把进度改回小于 100%。",
              keywords: "标记已读完 读完 100% 锁定 覆盖 进度"
            },
            {
              id: "item-detail-edit",
              btn: "✏️ 编辑（右上角） & 4 格概览（进度 / 时长 / 笔记 / 评分）",
              how: "点右上角「✏️ 编辑」打开书籍完整编辑窗（改书名、作者、出版社、字数、ISBN、封面、弃读状态、豆瓣暂无评分勾选）；点 4 格里的评分格直接弹快捷滑动评分窗。",
              why: "完整编辑后书籍自动标为「已修改」，重导入不覆盖；改评分直接点评分格最快。",
              keywords: "编辑 书籍信息 封面 字数 ISBN 弃读 详情页"
            },
            {
              id: "item-detail-review",
              btn: "✏️ 编辑评价（我的书评） & 原书划线动作键",
              how: "点「✏️ 编辑评价」（或双击书评区）写整本书读后感，失焦自动保存；每条划线下方都可直接打标签、写备注、点「📎 挂入」或「🧬 提炼永久卡」（划线/想法时间以微信官方为准）。",
              why: "读完一本书后写总结、逐章复盘划线并把精华直接送进永久卡片盒。",
              keywords: "书评 读后感 评价 划线 想法 官方时间 章节"
            }
          ]
        }
      ]
    },
    {
      id: "sec-vault",
      short: "5. 卢曼卡片笔记盒",
      title: "五、🗂️ 卢曼卡片笔记盒（永久卡·索引·图谱·书摘）",
      overview: "这里是整个应用的知识沉淀中心。顶部 4 个大图标板块分别是「🃏 永久卡」「🗺️ 主题索引」「🕸️ 关系图谱」「📑 书摘整理」（页面空白处左右滑动可切换），右上角常驻「📦 导出知识库（Obsidian .zip）」。每周只需花 10 分钟按永久卡顶部的横向看板顺次清零，知识网络就会自然滚雪球。",
      groups: [
        {
          id: "grp-vault-zettel",
          title: "🃏 永久卡：每周整理看板、编辑器与雏形卡",
          defaultOpen: true,
          intro: "一卡一观点，用自己的话写 3~5 句，不需要照抄原文（原文用挂入保存）。",
          items: [
            {
              id: "item-vault-pipeline",
              btn: "每周整理看板（全部卡片 / 🌱 雏形待完善 / 🏝️ 孤立未连 / 📂 未归主题 / ⏳ 待转化书摘） & 📝 草稿箱",
              how: "横向滑动并点击任意看板筛选（书摘整理页不重复展示看板），右上角点「📝 草稿箱」查看「+ 闪念」记下的草稿；下方工具栏含搜索、统一排序按钮、`+ 新建` 与 `折叠/展开子卡`。",
              why: "把抽象的“整理知识库”拆成 4 个清晰待办：清草稿雏形 → 连孤立卡 → 归主题索引 → 转待转化书摘。",
              keywords: "看板 雏形卡 待转化 孤立 未归主题 草稿箱 折叠子卡 流水线"
            },
            {
              id: "item-vault-editor",
              btn: "永久卡编辑器：💡 观点卡 / 📘 概念卡 · 置顶书摘来源 · 东西南北双链 · 智能推荐",
              btnHtml: `永久卡编辑器：<span class="manual-ui-btn">💡 观点卡</span> <span class="manual-ui-chip concept">📘 概念卡</span> · <span class="manual-ui-btn">✨ 智能推荐</span> · <span class="manual-ui-btn">🌱 顺手记下一张雏形</span>`,
              how: "写卡时顶部可切「观点卡 / 概念卡」（概念卡主要作为公共地基供其他观点卡溯源引用）；关联永久卡后一键点选东西南北方位并可补半句理由；来源书摘带「论据 / 批判 / 灵感」3 枚标签，点提炼时若库里已有相似旧卡，顶部直接提示一键改挂防重复。",
              howHtml: `写卡时顶部可切换 <span class="manual-ui-btn">💡 观点卡</span> / <span class="manual-ui-chip concept">📘 概念卡</span>（概念卡作为公共地基供其他观点卡 <span class="manual-ui-chip dir-n">⬆️ 溯源</span> 引用）；每条关联可直接点选 <span class="manual-ui-chip dir-n">⬆️ 溯源</span> <span class="manual-ui-chip dir-s">⬇️ 延伸</span> <span class="manual-ui-chip dir-w">⬅️ 类比</span> <span class="manual-ui-chip dir-e">➡️ 碰撞</span>；书摘来源提供 <span class="manual-ui-chip lit">📊 论据</span> <span class="manual-ui-chip lit">⚡ 批判</span> <span class="manual-ui-chip lit">💡 灵感</span> 3 枚专属标签。`,
              why: "彻底移除繁琐的父子编码负担，全面改用东西南北语义网 + 主题索引 (MOC) 组织知识，写卡更轻快、复看结构一目了然。",
              keywords: "永久卡 编辑器 概念卡 观点卡 书摘来源 智能推荐 雏形卡 东西南北 溯源 延伸 类比 碰撞 论据 批判 灵感 改挂"
            },
            {
              id: "item-vault-emerge",
              btn: "✨ 主题自然涌现提醒 & 一键归纳为主题卡",
              how: "给永久卡打上自定义主题词（每卡 1~3 个）；同一主题词攒满 3 张及以上（含雏形卡）时，顶部自动弹出涌现提示，可点单卡上的 × 剔除不相关卡后一键生成主题索引（点「暂不提示」不再反复打扰）。",
              why: "不用提前硬建分类目录，让主题结构从你真实的卡片积累中自然生长出来。",
              keywords: "主题涌现 自然涌现 主题词 归纳 3张"
            }
          ]
        },
        {
          id: "grp-vault-links",
          title: "🧭 东西南北 4 色罗盘 · 方向纸卡叠栈 · 本地 AI 双链",
          defaultOpen: true,
          intro: "不再区分晦涩的“主动连出/反向引用”与繁琐的父子编码：每张卡片统一以当前视角展示「⬆️ 溯源 / ⬇️ 延伸 / ⬅️ 类比 / ➡️ 碰撞」四向关系，配合实体纸卡叠栈四向穿梭。",
          items: [
            {
              id: "item-vault-card-stack",
              btn: "🃏 实体纸卡叠栈（东西南北四向翻卡与电脑横向滑窗）",
              btnHtml: `🃏 实体纸卡叠栈：<span class="manual-ui-chip dir-n">⬆️ 向上溯源</span> <span class="manual-ui-chip dir-s">⬇️ 向下延伸</span> <span class="manual-ui-chip dir-w">⬅️ 向左类比</span> <span class="manual-ui-chip dir-e">➡️ 向右碰撞</span>`,
              how: "点击任意卡片关联即可原地叠栈穿梭：顶部折叠条放溯源地基（点击向上翻入，旧卡落到底部书脊）；底部放延伸、类比与碰撞（延伸向下翻入、类比向左滑入、碰撞向右滑入，旧卡收到顶部书脊）；点任意书脊瞬间抽回，或点左上翻回/起点退回；电脑宽屏自动展开横向多栏滑窗。",
              howHtml: `点击任意关联即可原地叠栈漫游：顶部折叠条收起 <span class="manual-ui-chip dir-n">⬆️ 溯源</span>（点开<b>向上翻入 ↑</b>，旧卡落底部书脊）；底部展示 <span class="manual-ui-chip dir-s">⬇️ 延伸</span>（<b>向下翻入 ↓</b>）、<span class="manual-ui-chip dir-w">⬅️ 类比</span>（<b>向左滑入 ←</b>）与 <span class="manual-ui-chip dir-e">➡️ 碰撞</span>（<b>向右滑入 →</b>）；随时点 <span class="manual-ui-btn">← 翻回</span> <span class="manual-ui-btn">⌂ 起点</span> 或点击上下书脊瞬间抽回。`,
              why: "物理翻卡方向与东西南北箭头完全一致，不需要记忆谁是“引用”谁是“被引用”，概念卡会自动汇总所有引用它的观点卡到「⬇️ 延伸」。",
              keywords: "纸卡叠栈 叠卡 堆叠 翻卡 书脊 抽回 上下 左右 方向 东西南北 溯源 延伸 类比 碰撞 横向滑窗 Andy 翻回"
            },
            {
              id: "item-vault-backlink-unlinked",
              btn: "🔍 发现潜在未链接关联（一键补链）",
              btnHtml: `🔍 发现潜在未链接关联：<span class="manual-ui-btn primary">＋ 补链</span>`,
              how: "写卡或翻卡时，系统自动扫描提到核心词或同主题概念但尚未建链的其他卡片，可先点卡叠栈浏览，或直接点右侧一键补链。",
              howHtml: `写卡或翻卡时，系统自动找出提到核心词或同主题但尚未连线的卡片，点卡片预览或直接点 <span class="manual-ui-btn primary">＋ 补链</span> 一键连入知识网。`,
              why: "把隐藏在旧笔记里的潜在共鸣自动浮出水面，不用靠人脑死记硬背就能持续织密个人知识网。",
              keywords: "反向链接 反链 潜在关联 未链接关联 未链接提及 一键补链 补链 发现关联"
            },
            {
              id: "item-vault-local-ai",
              btn: "🧠 本地 AI 智能双链（Transformers.js 量化小模型 · 断网可用 · 0 费用）",
              how: "前往「⚙️ 设置 → 偏好与工具」打开「🧠 本地 AI 智能双链」（也可在写永久卡时点提示条「去开启」）。首次开启会下载约 24MB 的中文语义向量模型（bge-small-zh-v1.5 量化版，默认走国内镜像 hf-mirror.com 且不通自动回退），下载一次即永久缓存在本机浏览器，之后完全断网也能秒开；系统在后台自动为每张永久卡和书摘计算 512 维语义向量并存在本机 IndexedDB（不占主备份体积、笔记绝不上传）。换设备不想重算时，可在设置里用「📤 导出向量缓存 / 📥 导入向量缓存」单独迁移。",
              why: "写新卡时，即使两张来自不同书的卡片「一个字都不重合」，本地 AI 也能在几十毫秒内把思想内核相通或视角碰撞的旧卡推到你面前，一键补链并自动预填 ⬅️ 类比 / ➡️ 碰撞。",
              keywords: "本地 AI 智能双链 语义 向量 Transformers.js WebGPU WASM 断网 离线 隐私 跨书共鸣 观点碰撞 bge 导出 导入 向量缓存"
            },
            {
              id: "item-vault-link-colors",
              btn: "罗盘与卡片徽章图例",
              btnHtml: `罗盘与徽章图例：<span class="manual-ui-chip dir-n">⬆️ 溯源</span> <span class="manual-ui-chip dir-s">⬇️ 延伸</span> <span class="manual-ui-chip dir-w">⬅️ 类比</span> <span class="manual-ui-chip dir-e">➡️ 碰撞</span> <span class="manual-ui-chip concept">📘 概念</span> <span class="manual-ui-chip seed">🌱 雏形</span> <span class="manual-ui-chip lit">📊 论据</span> <span class="manual-ui-chip linked">🧬 已关联</span>`,
              how: "点击任意关联胶囊或徽章均可打开原地纸卡叠栈，通过顶部按钮快速返回。",
              howHtml: `点击任意关联胶囊均会打开「实体纸卡叠栈」，顶栏常驻 <span class="manual-ui-btn">← 翻回</span> <span class="manual-ui-btn">⌂ 起点</span> <span class="manual-ui-btn">✕ 关闭</span>，点击上下书脊可一步抽回任意途经卡片。`,
              why: "各徽章含义：溯源=底层原理/概念定义；延伸=推论案例/应用；类比=跨界同构/辨析；碰撞=反例/适用边界；概念=公共地基词条；雏形=待完善卡；论据/批判/灵感=书摘来源关系；已关联=该书摘已入卡。",
              whyHtml: `<span class="manual-ui-chip dir-n">⬆️ 溯源</span> 底层原理/前置原因/概念定义　<span class="manual-ui-chip dir-s">⬇️ 延伸</span> 案例推演/行动落地　<span class="manual-ui-chip dir-w">⬅️ 类比</span> 跨界同构/概念辨析　<span class="manual-ui-chip dir-e">➡️ 碰撞</span> 反例/边界/观点冲突<br/><span class="manual-ui-chip concept">📘 概念</span> 公共地基词条　<span class="manual-ui-chip seed">🌱 雏形</span> 待完善卡　<span class="manual-ui-chip lit">📊 论据</span> <span class="manual-ui-chip lit">⚡ 批判</span> <span class="manual-ui-chip lit">💡 灵感</span> 书摘来源关系　<span class="manual-ui-chip linked">🧬 已关联</span> 书摘已入永久卡`,
              keywords: "双链 双向链接 颜色 徽章 东西南北 溯源 延伸 类比 碰撞 概念 雏形 论据 批判 灵感 浮窗 关联理由"
            }
          ]
        },
        {
          id: "grp-vault-moc-graph-lit",
          title: "🗺️ 主题索引 (MOC) · 🕸️ 关系图谱 · 📑 书摘整理",
          defaultOpen: false,
          intro: "卡片盒另外三大视图，分别用于「建立目录」「俯瞰网络」「批量转化书摘」。",
          items: [
            {
              id: "item-vault-moc",
              btn: "🗺️ 主题索引（▶ N子卡 / ✏️ 编排顺序 / 📤 导出大纲 / 排序）",
              how: "主干卡自动标号 1,2,3…，有子卡时点右侧「▶ N子卡」原地展开；编辑时可点「✨ 智能推荐加卡」，左侧 ☰ 拖动或 ↑↓ 调序，右侧 × 移出带二次确认。",
              why: "永久卡超过几十张后，用 5~12 张主干卡组成一张知识领域的结构化地图。",
              keywords: "主题索引 MOC 目录 编排 拖动 排序 导出大纲 子卡"
            },
            {
              id: "item-vault-graph",
              btn: "🕸️ 关系图谱（⛶ 全屏筛选 / 双指旋转 / 🎯 聚焦关联 / 卢曼知识建构）",
              how: "单指拖拽平移或拖节点，双指捏合缩放且手机端支持双指无极旋转（电脑可点右侧 ⟳ 或 Shift+滚轮，所有文字始终保持正向）；点「⛶ 全屏」后底部节点筛选条（主题索引 / 书摘 / 孤立点 / → 箭头）依然随时可点；单击节点看速览并可点「🎯 聚焦关联」（在「仅看直接相连」与「扩大一层延伸」间切换）或「✏️ 原地编辑」，双击打开详情浮窗。",
              why: "节点圆点越大代表连线越密集；实线表示父子衍生、主题收录或书摘溯源，虚线表示跨分支横向双链，箭头 → 指向衍生子卡或被引用的卡片。结合卢曼卡片笔记法日常这样用：① 写新卡前先看相近旧卡的「🎯 聚焦关联」，看清周边观点再找准安家位置、避免重复造卡；② 每周打开「孤立点」，给漂在边缘的无连线卡片补上至少一条连线并写一句理由（支持/反驳/延伸/案例）；③ 发现某处自然聚出 5 张以上互连卡片时，顺手归纳为主题索引 (MOC)，写文章时直接顺着它出大纲。",
              whyHtml: `<div style="margin-bottom:5px;"><b>节点与连线图例：</b><span class="manual-color-badge"><span class="manual-color-dot" style="background:#8b5cf6"></span>📘 概念卡</span><span class="manual-color-badge"><span class="manual-color-dot" style="background:#3b82f6"></span>💡 观点卡</span><span class="manual-color-badge"><span class="manual-color-dot" style="background:#10b981"></span>🗺️ 主题索引</span><span class="manual-color-badge"><span class="manual-color-dot" style="background:#f59e0b"></span>📖 书摘</span>（圆点越大=连线越多）<br/>选中节点亮起罗盘 4 色连线：<span class="manual-ui-chip dir-n">⬆️ 溯源</span> <span class="manual-ui-chip dir-s">⬇️ 延伸</span> <span class="manual-ui-chip dir-w">⬅️ 类比弧线</span> <span class="manual-ui-chip dir-e">➡️ 碰撞虚线</span>。</div><div><b>单击节点直接全文展开</b>，点浮卡顶部 <span class="manual-ui-btn">▾</span> 可收起为简要模式；点 <span class="manual-ui-btn">⌖</span> 仅居中定位、不改变当前缩放与角度。</div>`,
              keywords: "关系图谱 图谱 节点 全屏 图例 颜色 实线 虚线 箭头 孤立点 聚焦 直接相连 延伸 旋转 双指旋转 卢曼 知识体系 MOC"
            },
            {
              id: "item-vault-lit",
              btn: "📑 书摘整理（横向筛选胶囊 / 排序 / 📤 导出书摘 .md）",
              how: "点顶部「全部 / ⏳ 待转化 / 🧬 已关联 / 各用途标签」横向胶囊细筛，按编辑时间/创建时间/书名排序，点「📤 导出书摘」生成单个 Markdown 文档。",
              why: "只汇聚已整理的正向书摘（不含阅读随记），方便每周批量转化或导出发长文、粘贴到 Notion。",
              keywords: "书摘整理 待转化 导出书摘 Markdown md 筛选"
            }
          ]
        }
      ]
    },
    {
      id: "sec-settings",
      short: "6. 设置、备份与安全",
      title: "六、⚙️ 设置、微信同步、备份与常用工具",
      overview: "点右上角「⚙️ 设置」打开，顶部分为「📥 同步导入」「💾 备份恢复」「🛠️ 偏好工具」3 个标签页，左上角版本号点一下可随时看「📋 更新日志」。所有数据默认用 IndexedDB 大容量存在本机浏览器中。",
      groups: [
        {
          id: "grp-settings-sync",
          title: "📥 同步导入（微信读书与文件粘贴）",
          defaultOpen: true,
          intro: "支持密钥自动同步与离线文件/粘贴导入，密钥仅存在你自己的设备里。",
          items: [
            {
              id: "item-sync-weread",
              btn: "微信读书密钥配置 & 增量同步 / 全量同步 / 单本同步",
              how: "填入微信读书密钥后保存：平时点顶栏「🔄 导入最新」做快速增量同步；想把历史旧书的划线/想法时间全部按官方校准，可在设置里跑一次「全量同步」或「单本同步」。",
              why: "一次补齐进度、阅读时长、开读/读完日期、字数、新划线与官方累计时长；导入真实数据或新建首张永久卡后会自动清理未编辑的示例书目。",
              keywords: "微信读书 密钥 增量同步 全量同步 单本同步 官方时间 示例数据"
            },
            {
              id: "item-sync-file",
              btn: "文件导入（.zip / .md） & 文本复制粘贴导入",
              how: "选择微信读书导出的笔记文件或直接粘贴文本，点击解析并确认增量合并。",
              why: "不配置密钥也能随时导入微信读书笔记，导入前支持差异预览。",
              keywords: "文件导入 zip md 粘贴 导入"
            }
          ]
        },
        {
          id: "grp-settings-backup",
          title: "💾 双层 7 份备份、智能增量合并与 Obsidian 导出",
          defaultOpen: false,
          intro: "防误删靠「应用内 7 天自动快照」，换手机或清缓存靠「外部 .json 全量备份」。",
          items: [
            {
              id: "item-backup-layers",
              btn: "🕒 7 天自动快照 & 💾 导出/恢复全量备份 (.json)",
              how: "每天首次打开自动存 1 份应用内快照（最多留 7 份）可一键对比回滚；导出 `.json`（带时间戳、不含密钥）存到手机文件或网盘；电脑 Chrome/Edge 可绑定备份文件夹自动留 7 份并「⚡ 一键恢复最新备份」。",
              why: "导入外部 `.json` 前会逐项对比「现有 vs 将导入」数量，默认推荐「🔀 智能增量合并」（多端无损汇总，保留较新修改），也保留「全量覆盖还原」。",
              keywords: "备份 恢复 快照 7天 json 增量合并 多端 换手机 IndexedDB"
            },
            {
              id: "item-backup-obsidian",
              btn: "📦 导出 Obsidian 知识库 (.zip)（与 .md / .json 区别）",
              how: "在设置备份页或卡片盒右上角点击「📦 导出知识库」，解压后用 Obsidian「打开本地仓库」。",
              why: "三种导出分工明确：`.zip` 给 Obsidian 浏览完整 `[[双链]]` 与图谱；`.md` 仅导已整理书摘发文章；`.json` 专用于本应用完整恢复与多端同步。",
              keywords: "Obsidian 导出 zip md json 区别 知识库"
            }
          ]
        },
        {
          id: "grp-settings-tools",
          title: "🛠️ 偏好设置与常用工具",
          defaultOpen: false,
          intro: "防误关、无损回收站、统一标签管理与手动查新版本都在这里。",
          items: [
            {
              id: "item-tools-autosave",
              btn: "编辑器保存偏好（未保存提醒 / 关闭时自动保存）",
              how: "在偏好工具页切换开关。",
              why: "默认修改后点关闭会弹窗询问「保存并关闭」或「放弃修改」防丢稿；图省事可改为「关闭时自动保存」。",
              keywords: "自动保存 未保存 防丢 编辑器 偏好"
            },
            {
              id: "item-tools-trash",
              btn: "🗑️ 回收站（永久卡与主题索引无损恢复）",
              how: "打开回收站查看已删除的永久卡或主题索引，点「恢复」或「彻底清空」。",
              why: "删除时会连同当时的双链、所属主题索引位置和子卡关系一起拍快照，误删也能 100% 无损还原。",
              keywords: "回收站 误删 恢复 删除 还原"
            },
            {
              id: "item-tools-tags",
              btn: "🏷️ 标签管理",
              how: "在弹窗顶部切换「书摘标签」与「永久卡主题词」，支持新增、改名、隐藏、合并或删除。",
              why: "改名或删除正在使用的标签前会先展示受影响卡片列表，可选「仅隐藏保留历史」「合并到其他标签」或「同时清除」。",
              keywords: "标签管理 合并标签 改名 隐藏 主题词"
            },
            {
              id: "item-tools-misc",
              btn: "🔄 检查新版本 / 📋 更新日志 / 📖 完整使用手册",
              how: "点「🔄 检查新版本」立刻检测线上最新构建；点「📋 更新日志」查看相对 v2.1.0 的全部升级说明。",
              why: "随时确认自己是否已是最新版，不丢任何本地笔记一键平滑升级。",
              keywords: "检查更新 新版本 更新日志 版本"
            },
            {
              id: "item-tools-cloud-ai",
              btn: "☁️ 私人云端 AI（智谱 / 魔搭 / 腾讯混元 + CF + Gemini 免费接力）",
              how: "在 Cloudflare Pages 环境变量中配置专属口令 AI_ACCESS_KEY，并按需添加一个或多个国内免费 API Key（ZHIPU_API_KEY 智谱 GLM-4.7-Flash 永久免费、MODELSCOPE_API_KEY 魔搭每日 2000 次免费、HUNYUAN_API_KEY 腾讯云 TokenHub 新加坡 hy4-flash 100 万免费 Tokens）或 GEMINI_API_KEY，随后在「设置 → 偏好工具 → 私人云端 AI」填一次口令并验证即可；下拉框支持切为「自动接力」或「国内免费优先」。",
              why: "未填的 Key 会自动跳过、互不影响；任一平台触发限流或超时（12~15s）时无缝切到下一家，显著提升批量书摘打标、永久卡体检与实时双链推荐的可用额度与速度；公开访客默认不可见，零额度泄露。各家免费额度与到期时间可在「设置 → 偏好工具 → 私人云端 AI → 查看各云端 AI 免费额度、限制与防坑说明」中随时展开核对。",
              keywords: "云端 AI 私人 AI 智谱 GLM BigModel 魔搭 ModelScope 腾讯混元 Hunyuan Gemini Cloudflare 免费 API 接力 限流 批处理"
            },
            {
              id: "item-tools-dev-studio",
              btn: "🛠️ 可视化开发者模式（?dev=1）",
              how: "在「偏好与工具」底部折叠区点「开启可视化开发者模式」（或在网址末尾加 ?dev=1）。切到「🎯 点选」后点任意按钮或文字即可调文案/字号/颜色/顺序并写点评，也支持「🎨 全局」配色字号、「🧪 模拟」测试浮窗与电脑端「📱 视口」模拟；最后点「📋 修改单」一键复制发给 AI 固化。",
              why: "无需懂代码即可所见即所得地提界面修改意见，所有临时调整与真实笔记完全隔离，随时可一键还原。",
              keywords: "开发者模式 dev 调按钮 改文字 点评 批注 修改单 视口模拟 全局样式 主题调试"
            }
          ]
        }
      ]
    },
    {
      id: "sec-faq",
      short: "7. 手势、快捷键与 FAQ",
      title: "七、⚡ 全站手势、快捷键与常见问答",
      overview: "记住 3 个顺手的小交互（双击编辑、页内左右滑、逐层返回），手机和电脑用起来都能快一倍。",
      groups: [
        {
          id: "grp-faq-gestures",
          title: "⚡ 手势与快捷键一览",
          defaultOpen: true,
          intro: "全站保持一致的直觉操作，不用死记。",
          items: [
            {
              id: "item-gesture-dbl",
              btn: "全站双击（手机双点）直接编辑",
              how: "在任意书摘、永久卡、主题索引、书籍或书评上双击/双点。",
              why: "省去寻找「编辑」按钮的步骤，光标直接落到点击处附近。",
              keywords: "双击 双点 编辑 快捷 交互"
            },
            {
              id: "item-gesture-swipe",
              btn: "页面内左右滑动 & 逐层返回（Esc / 边缘手势）",
              how: "在书架空白处左右滑切年份胶囊；在随机回顾/卡片盒空白处左右滑切顶部板块（滑动胶囊条、看板、图谱或屏幕边缘 36px 返回区不会误触）；按 Esc 或手机边缘返回逐层退出。",
              why: "单手切板块流畅自然，同时彻底避免误切底栏或与横向滚动条打架。",
              keywords: "滑动 左右滑 手势 Esc 返回 边缘"
            }
          ]
        },
        {
          id: "grp-faq-qa",
          title: "💡 新手常见 5 个疑问",
          defaultOpen: false,
          intro: "用得最多、最容易卡壳的问题都在这里一句话讲明白。",
          items: [
            {
              id: "item-faq-start",
              btn: "问：历史书摘几千条，完全不知从哪开始？",
              how: "打开「🎲 随机回顾」→ 勾选「💭 仅看带个人想法」。",
              why: "当年让你停下来写过想法的句子含金量最高，先从这里刷最容易写出第一批永久卡。",
              keywords: "几千条 太多 开始 历史书摘 想法 FAQ"
            },
            {
              id: "item-faq-attach-vs-new",
              btn: "问：好书摘该点「📎 挂入」还是「🧬 提炼永久卡」？",
              how: "先问自己：它的核心道理我之前写过类似永久卡吗？",
              why: "写过就点「📎 挂入」当新案例/反例；没写过或提出了全新视角，才点「🧬 提炼永久卡」。",
              keywords: "挂入 提炼 区别 什么时候 新建 FAQ"
            },
            {
              id: "item-faq-parent",
              btn: "问：新建永久卡不知道该挂在哪张父卡下？",
              how: "直接留空不选即可。",
              why: "系统会自动设为独立「🌳 主干父卡」并编号，日后随时可双击编辑更换父卡，树状缩进会自动更新。",
              keywords: "父卡 留空 分类 编号 主干 FAQ"
            },
            {
              id: "item-faq-douban",
              btn: "问：豆瓣查分有时会跳去豆瓣 App/网页，或者批量查暂停了？",
              how: "单本跳转后看完分切回本页会自动弹评分窗；批量暂停后稍等片刻再点「🔍 查豆瓣」会接着查剩下的，或用「🤖 AI补全」。",
              why: "豆瓣对云服务器有频率限制，本应用严守不绕过验证码，因此受限时自动切换兜底流程，保证绝不卡死。",
              keywords: "豆瓣 限流 跳转 暂停 为什么 查不到 FAQ"
            }
          ]
        }
      ]
    }
  ];

  // 单一数据源映射：将各页 ❓ / ⓘ 说明浮窗直接绑定到完整手册章节与条目，保证 100% 同步
  const POPOVER_PRESETS = {
    review: {
      title: "🎲 消化新书摘说明",
      secId: "sec-review",
      groupIds: ["grp-review-digest", "grp-review-tags"]
    },
    reviewRevisit: {
      title: "🧬 重温永久卡说明",
      secId: "sec-review",
      groupIds: ["grp-review-revisit"]
    },
    tags: {
      title: "🏷️ 书摘 5 个固定用途标签说明",
      secId: "sec-review",
      itemIds: ["item-review-tags", "item-tools-tags"]
    },
    attach: {
      title: "📎 挂入已有永久卡 vs 提炼新卡",
      secId: "sec-review",
      itemIds: ["item-review-attach", "item-review-extract", "item-faq-attach-vs-new"]
    },
    shelf: {
      title: "📚 书架与年度统计说明",
      secId: "sec-shelf",
      groupIds: ["grp-shelf-stats", "grp-shelf-rating", "grp-shelf-douban", "grp-shelf-sort"]
    },
    annual: {
      title: "📚 书架与年度统计说明",
      secId: "sec-shelf",
      groupIds: ["grp-shelf-stats", "grp-shelf-rating"]
    },
    bookDetail: {
      title: "📖 单本书详情页说明",
      secId: "sec-detail",
      groupIds: ["grp-detail-all"]
    },
    zettel: {
      title: "🃏 永久卡片详细说明",
      secId: "sec-vault",
      groupIds: ["grp-vault-zettel", "grp-vault-links"]
    },
    links: {
      title: "🃏 纸卡叠栈翻阅、反链上下文与未链接发现",
      secId: "sec-vault",
      groupIds: ["grp-vault-links"],
      itemIds: ["item-vault-editor"]
    },
    moc: {
      title: "🗺️ 主题索引 (MOC) 说明",
      secId: "sec-vault",
      itemIds: ["item-vault-moc", "item-vault-emerge"]
    },
    graph: {
      title: "🕸️ 关系图谱说明",
      secId: "sec-vault",
      itemIds: ["item-vault-graph"]
    },
    lit: {
      title: "📑 书摘整理说明",
      secId: "sec-vault",
      itemIds: ["item-vault-lit", "item-review-tags"]
    },
    settings: {
      title: "⚙️ 设置、同步与数据安全说明",
      secId: "sec-settings",
      groupIds: ["grp-settings-sync", "grp-settings-backup", "grp-settings-tools"]
    },
    export: {
      title: "💾 备份与三种导出说明",
      secId: "sec-settings",
      groupIds: ["grp-settings-backup"]
    },
    shortcuts: {
      title: "⚡ 手势操作与快捷键",
      secId: "sec-faq",
      groupIds: ["grp-faq-gestures"]
    }
  };

  function esc(str) {
    if (typeof escapeHtml === "function") return escapeHtml(str);
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function highlightTerms(text, terms) {
    const src = String(text || "");
    const clean = [...new Set((terms || []).filter(Boolean))].sort((a, b) => b.length - a.length);
    if (!clean.length) return esc(src);
    const re = new RegExp(`(${clean.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
    return src.split(re).map((p, i) => (i % 2 === 1 ? `<mark class="manual-mark">${esc(p)}</mark>` : esc(p))).join("");
  }

  function findSection(secId) {
    return MANUAL_SECTIONS.find((s) => s.id === secId) || MANUAL_SECTIONS[0];
  }

  function findItemMeta(itemId) {
    for (const sec of MANUAL_SECTIONS) {
      for (const grp of sec.groups) {
        for (const it of grp.items) {
          if (it.id === itemId) return { sec, grp, item: it };
        }
      }
    }
    return null;
  }

  let _manualRendered = false;
  let _manualSearchHits = [];
  let _manualHitCursor = -1;
  let _manualAllExpanded = false;

  function renderFullManualDom(force = false) {
    if (_manualRendered && !force) return;
    const body = document.getElementById("manualScrollBody");
    const tocBox = document.getElementById("manualTocChips");
    const hotBox = document.getElementById("manualHotChips");
    if (!body) return;
    _manualRendered = true;

    if (hotBox) {
      hotBox.innerHTML = `<span class="manual-hot-lbl">热搜：</span>` + MANUAL_HOT_KEYWORDS.map((kw) =>
        `<button type="button" class="manual-hot-chip" onclick="setManualSearchQuery('${esc(kw)}')">${esc(kw)}</button>`
      ).join("");
    }

    if (tocBox) {
      tocBox.innerHTML = MANUAL_SECTIONS.map((s) =>
        `<button type="button" class="manual-toc-chip" onclick="jumpManualSection('${s.id}', false)">${esc(s.short)}</button>`
      ).join("");
    }

    const scenariosHtml = `
      <div class="manual-hero-card">
        <div class="manual-hero-title">把零散阅读与划线，沉淀成可复用的个人认知网络</div>
        <p class="manual-hero-desc">先看「高频场景」直达常见需求，或点下方任意板块按<strong>「整体用法 → 具体按键」</strong>查阅；顶部支持<strong>关键词搜索</strong>，点结果直接展开并高亮定位。每页左上角 <code>❓</code> 浮窗与本手册实时同步。</p>
      </div>
      <div class="manual-scenarios-block">
        <div class="manual-sub-heading">⚡ 高频场景直达（点一下直接定位）</div>
        <div class="manual-scenarios-grid">
          ${MANUAL_SCENARIOS.map((sc) => `
            <button type="button" class="manual-scenario-card" onclick="jumpManualToItem('${sc.targetItem}', '${sc.targetSec}')">
              <div class="manual-scenario-head"><span class="manual-scenario-ico">${sc.icon}</span><b>${esc(sc.title)}</b></div>
              <div class="manual-scenario-desc">${esc(sc.desc)}</div>
            </button>
          `).join("")}
        </div>
      </div>
    `;

    const sectionsHtml = MANUAL_SECTIONS.map((sec) => `
      <section id="${sec.id}" class="manual-sec-card">
        <h3 class="manual-sec-title">${esc(sec.title)}</h3>
        <div class="manual-sec-overview">
          <span class="manual-overview-tag">整体怎么用</span>
          <span>${esc(sec.overview)}</span>
        </div>
        <div class="manual-acc-list">
          ${sec.groups.map((grp) => `
            <details id="${grp.id}" class="manual-acc" ${grp.defaultOpen ? "open" : ""}>
              <summary class="manual-acc-summary">
                <span class="manual-acc-title">${esc(grp.title)}</span>
                <span class="manual-acc-count">${grp.items.length} 项</span>
              </summary>
              <div class="manual-acc-body">
                ${grp.intro ? `<div class="manual-acc-intro">${esc(grp.intro)}</div>` : ""}
                <div class="manual-item-list">
                  ${grp.items.map((it) => `
                    <div id="${it.id}" class="manual-item-row" data-sec="${sec.id}" data-grp="${grp.id}">
                      <div class="manual-item-btn-name">${it.btnHtml || esc(it.btn)}</div>
                      ${(it.howHtml || it.how) ? `<div class="manual-item-detail"><span class="manual-item-k">怎么用</span><span>${it.howHtml || esc(it.how)}</span></div>` : ""}
                      <div class="manual-item-detail"><span class="manual-item-k why">作用</span><span>${it.whyHtml || esc(it.why)}</span></div>
                    </div>
                  `).join("")}
                </div>
              </div>
            </details>
          `).join("")}
        </div>
      </section>
    `).join("");

    body.innerHTML = scenariosHtml + sectionsHtml;
  }

  function _flashElement(el) {
    if (!el) return;
    el.classList.remove("manual-hit-flash");
    void el.offsetWidth;
    el.classList.add("manual-hit-flash");
  }

  function _scrollOverlayTo(targetEl, recordOrigin = true) {
    const overlay = document.getElementById("manualOverlay");
    if (!overlay || !targetEl) return;
    if (recordOrigin && typeof manualScrollStack !== "undefined") {
      manualScrollStack.push(overlay.scrollTop);
      if (typeof updateManualBackBtn === "function") updateManualBackBtn();
    }
    const stickyH = (document.querySelector(".manual-sticky-head")?.offsetHeight || 110) + 12;
    const overlayRect = overlay.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const nextTop = Math.max(0, overlay.scrollTop + (targetRect.top - overlayRect.top) - stickyH);
    overlay.scrollTo({ top: nextTop, behavior: "smooth" });
    _flashElement(targetEl);
  }

  function jumpManualToItem(itemId, secId = "", recordOrigin = true) {
    renderFullManualDom();
    const meta = findItemMeta(itemId);
    const targetEl = document.getElementById(itemId) || (secId ? document.getElementById(secId) : null);
    if (!targetEl) return;

    if (meta && meta.grp) {
      const det = document.getElementById(meta.grp.id);
      if (det && det.tagName === "DETAILS") det.open = true;
    } else {
      const parentDet = targetEl.closest("details");
      if (parentDet) parentDet.open = true;
    }

    // 若结果下拉展开着，先收起结果列表以免遮挡正文（保留上方命中计数与上下跳转条）
    const listEl = document.getElementById("manualSearchHitList");
    if (listEl) listEl.classList.add("hidden");
    const toggleResBtn = document.getElementById("manualSearchToggleListBtn");
    if (toggleResBtn) toggleResBtn.textContent = "展开列表 ▾";

    requestAnimationFrame(() => {
      _scrollOverlayTo(targetEl, recordOrigin);
    });
  }

  function jumpManualSectionNew(secId, recordOrigin = true) {
    renderFullManualDom();
    const el = document.getElementById(secId);
    if (!el) return;
    if (typeof toggleManualToc === "function") toggleManualToc(false);
    // 展开该章节第一个折叠组，方便直接阅读
    const firstDet = el.querySelector("details.manual-acc");
    if (firstDet) firstDet.open = true;
    requestAnimationFrame(() => {
      _scrollOverlayTo(el, recordOrigin);
    });
  }

  function toggleAllManualAccordions() {
    renderFullManualDom();
    _manualAllExpanded = !_manualAllExpanded;
    document.querySelectorAll("#manualScrollBody details.manual-acc").forEach((d) => {
      d.open = _manualAllExpanded;
    });
    const btn = document.getElementById("manualExpandAllBtn");
    if (btn) btn.textContent = _manualAllExpanded ? "折叠全部" : "展开全部";
  }

  function onManualSearchInput() {
    renderFullManualDom();
    const inp = document.getElementById("manualSearchInput");
    const clearBtn = document.getElementById("manualSearchClearBtn");
    const hotBox = document.getElementById("manualHotChips");
    const resPanel = document.getElementById("manualSearchResults");
    const hitList = document.getElementById("manualSearchHitList");
    const navBar = document.getElementById("manualSearchNavBar");
    const countEl = document.getElementById("manualSearchCount");
    const toggleBtn = document.getElementById("manualSearchToggleListBtn");
    if (!inp || !resPanel || !hitList) return;

    const raw = inp.value.trim();
    if (clearBtn) clearBtn.classList.toggle("hidden", !raw);
    if (hotBox) hotBox.classList.toggle("hidden", Boolean(raw));

    if (!raw) {
      _manualSearchHits = [];
      _manualHitCursor = -1;
      resPanel.classList.add("hidden");
      hitList.replaceChildren();
      return;
    }

    const terms = raw.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = [];

    MANUAL_SECTIONS.forEach((sec) => {
      sec.groups.forEach((grp) => {
        grp.items.forEach((it) => {
          const hayBtn = it.btn.toLowerCase();
          const hayAll = `${sec.title} ${sec.overview} ${grp.title} ${it.btn} ${it.how} ${it.why} ${it.keywords || ""}`.toLowerCase();
          if (!terms.every((t) => hayAll.includes(t))) return;
          let score = 0;
          terms.forEach((t) => {
            if (hayBtn.includes(t)) score += 30;
            if ((it.keywords || "").toLowerCase().includes(t)) score += 20;
            if (it.why.toLowerCase().includes(t) || it.how.toLowerCase().includes(t)) score += 12;
            if (grp.title.toLowerCase().includes(t)) score += 8;
          });
          hits.push({
            score,
            secId: sec.id,
            secShort: sec.short,
            grpId: grp.id,
            itemId: it.id,
            title: it.btn,
            snippet: `${it.how} ${it.why}`
          });
        });
      });
    });

    hits.sort((a, b) => b.score - a.score);
    _manualSearchHits = hits;
    _manualHitCursor = hits.length ? 0 : -1;

    resPanel.classList.remove("hidden");
    hitList.classList.remove("hidden");
    if (toggleBtn) toggleBtn.textContent = "收起列表 ▴";

    if (!hits.length) {
      if (navBar) navBar.classList.add("hidden");
      hitList.innerHTML = `<div class="manual-search-empty">未找到包含「${esc(raw)}」的说明，试试换个词如：豆瓣、评分、同步、双链、备份、回收站</div>`;
      return;
    }

    if (navBar) navBar.classList.remove("hidden");
    if (countEl) countEl.textContent = `找到 ${hits.length} 处相关说明`;

    hitList.innerHTML = hits.map((h, idx) => `
      <button type="button" class="manual-hit-item ${idx === 0 ? "active" : ""}" data-hit-idx="${idx}" onclick="selectManualSearchHit(${idx})">
        <div class="manual-hit-top">
          <span class="manual-hit-sec">${esc(h.secShort)}</span>
          <span class="manual-hit-title">${highlightTerms(h.title, terms)}</span>
        </div>
        <div class="manual-hit-snippet">${highlightTerms(h.snippet, terms)}</div>
      </button>
    `).join("");
  }

  function selectManualSearchHit(idx) {
    if (!_manualSearchHits.length) return;
    const safeIdx = ((idx % _manualSearchHits.length) + _manualSearchHits.length) % _manualSearchHits.length;
    _manualHitCursor = safeIdx;
    const hit = _manualSearchHits[safeIdx];
    const countEl = document.getElementById("manualSearchCount");
    if (countEl) countEl.textContent = `第 ${safeIdx + 1} / ${_manualSearchHits.length} 处`;
    document.querySelectorAll("#manualSearchHitList .manual-hit-item").forEach((el, i) => {
      el.classList.toggle("active", i === safeIdx);
    });
    jumpManualToItem(hit.itemId, hit.secId, true);
  }

  function stepManualSearchHit(delta) {
    if (!_manualSearchHits.length) return;
    const next = _manualHitCursor < 0 ? 0 : _manualHitCursor + delta;
    selectManualSearchHit(next);
  }

  function toggleManualSearchHitList() {
    const listEl = document.getElementById("manualSearchHitList");
    const btn = document.getElementById("manualSearchToggleListBtn");
    if (!listEl) return;
    const willShow = listEl.classList.contains("hidden");
    listEl.classList.toggle("hidden", !willShow);
    if (btn) btn.textContent = willShow ? "收起列表 ▴" : "展开列表 ▾";
  }

  function setManualSearchQuery(kw) {
    const inp = document.getElementById("manualSearchInput");
    if (!inp) return;
    inp.value = kw || "";
    onManualSearchInput();
    inp.focus();
  }

  function clearManualSearch() {
    const inp = document.getElementById("manualSearchInput");
    if (inp) inp.value = "";
    onManualSearchInput();
  }

  // 从单一数据源动态生成每页 ❓ / ⓘ 说明浮窗内容，确保与完整手册 100% 同步
  function buildManualPopover(key = "review") {
    const preset = POPOVER_PRESETS[key] || POPOVER_PRESETS.review;
    const sec = findSection(preset.secId);
    const items = [];
    const seen = new Set();

    if (Array.isArray(preset.groupIds)) {
      preset.groupIds.forEach((gid) => {
        const g = sec.groups.find((x) => x.id === gid);
        if (g) {
          g.items.forEach((it) => {
            if (!seen.has(it.id)) { seen.add(it.id); items.push(it); }
          });
        }
      });
    }
    if (Array.isArray(preset.itemIds)) {
      preset.itemIds.forEach((iid) => {
        const m = findItemMeta(iid);
        if (m && !seen.has(m.item.id)) { seen.add(m.item.id); items.push(m.item); }
      });
    }

    const html = `
      <div class="popover-overview-box">
        <div class="popover-overview-lbl">整体怎么用</div>
        <div>${esc(sec.overview)}</div>
      </div>
      <div class="popover-items-list">
        ${items.map((it) => `
          <div class="popover-item-card">
            <div class="popover-item-btn">${esc(it.btn)}</div>
            ${it.how ? `<div class="popover-item-line"><b>怎么用：</b>${esc(it.how)}</div>` : ""}
            <div class="popover-item-line"><b>作用：</b>${it.whyHtml || esc(it.why)}</div>
          </div>
        `).join("")}
      </div>
    `;

    return {
      title: preset.title || sec.title,
      secId: sec.id,
      firstItemId: items[0]?.id || "",
      html
    };
  }

  window.MANUAL_SECTIONS = MANUAL_SECTIONS;
  window.renderFullManualDom = renderFullManualDom;
  window.jumpManualToItem = jumpManualToItem;
  window.jumpManualSection = jumpManualSectionNew;
  window.toggleAllManualAccordions = toggleAllManualAccordions;
  window.onManualSearchInput = onManualSearchInput;
  window.selectManualSearchHit = selectManualSearchHit;
  window.stepManualSearchHit = stepManualSearchHit;
  window.toggleManualSearchHitList = toggleManualSearchHitList;
  window.setManualSearchQuery = setManualSearchQuery;
  window.clearManualSearch = clearManualSearch;
  window.buildManualPopover = buildManualPopover;
})();
