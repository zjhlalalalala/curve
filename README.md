# treasury-curve-monthly（国债+政府债收益率曲线月度自动更新）

每月月初由 GitHub Actions 自动从中国债券信息网抓取：
- **国债**即期 / 750工作日移动平均 / 60工作日移动平均 三表（上年末 + 报告年内各月末，11 项关键期限）→ `treasury_curves.json`
- **政府债（地方政府债）**单曲线（上年末 + 报告年内各月末，9 期限）→ `govbond_curves.json`

## 数据口径

- 国债接口：`https://yield.chinabond.com.cn/cbweb-mn/xy/init?gzr=<日期>&csz=<工作日数>`（bxjInit「保险合同准备金计量基准」页）
  - `csz=1` → 即期（1个工作日均值）；`csz=750/60` → 官方 750/60 工作日移动平均
  - 返回 0~50Y 细网格 JSON（3651 点），非交易日自动返回最近可得数据
  - 关键期限 11 项：1/5/10/15/20/30/50Y 直取整数年；1-10Y / 1-15Y / 1-20Y / 21-40Y = 区间内**整数年**算术平均
- 政府债接口：`https://yield.chinabond.com.cn/cbweb-czb-web/czb/czbQueryXy?zblx=xy&workTime=<日期>&qxmc=2`
  - 非工作日返回空数组 → 从月末锚点向前回溯 ≤12 天取首个有数据交易日（VBA GovBondFetch 同款）
  - 9 期限 1/2/3/5/7/10/15/20/30 年：精确匹配否则线性插值
- **时点口径（两类数据一致）**：月末若非工作日，回溯到该月**最后一个工作日**；gzr 请求参数与 date 标签都用该工作日；
  即期/750/60 三表同一评估日。上年末（上一年 12-31 回溯版）作较年初锚点。报告期 = 最新完整自然月。
- 较上月(BP)/较年初(BP) 由报告端统一计算，本仓库只存原始关键期限值

## 文件结构

```
├─ .github/workflows/update-treasury.yml   # 定时任务：每月第一个工作日 北京时间 09:00 / 12:00
├─ update_treasury.mjs                     # 抓取脚本（Node 20+，零依赖，一次运行输出两个 JSON）
├─ treasury_curves.json                    # 国债三表输出
├─ govbond_curves.json                     # 政府债单表输出
└─ README.md
```

## 定时机制说明

GitHub Actions 的 cron 不支持"第一个工作日"表达，实际实现为：
**每月 1-7 日每天北京时间 09:00 / 12:00 各触发一次，workflow 内判断当天是否为本月第一个工作日（周一至周五）**——
是则抓取并提交，否则 10 秒内空跑跳过。月初逢周六/周日会自动顺延到下一个工作日执行（例如 1 日是周日则 2 日 09:00 执行）。
判断只看周一至周五，不含法定节假日调休；因抓取的是历史月份数据，节假日当天即使触发也不影响数据正确性。
如需提前刷新，随时可到 Actions 页面手动 Run workflow（手动触发不受工作日判断限制）。

## 上传步骤（GitHub 网页即可，无需命令行）

1. GitHub 右上角 **+ → New repository**，名字建议 `treasury-curve-monthly`，**选 Public**（关键！private 的 raw 地址需要 token，报告读不到），不要初始化 README。
2. 进入仓库 → **Add file → Upload files**，把本文件夹的 `update_treasury.mjs`、`treasury_curves.json`、`README.md` 拖进去 → Commit。
3. 再 **Add file → Create new file**，文件名输入 `.github/workflows/update-treasury.yml`（输入 `/` 会自动建目录），把 yml 内容粘进去 → Commit。
4. 到仓库 **Actions** 页确认 workflow 已出现；可点 **Run workflow** 手动触发一次验证（约 1~2 分钟，绿色对勾 + `treasury_curves.json` 出现新提交即成功）。

## 报告端对接

报告 HTML（`集团偿付能力月度分析报告_2610_v22.html`）中找到 `CB_GH_JSONS`，把占位地址改成你的仓库：

```js
const CB_GH_JSONS=[
  'https://raw.githubusercontent.com/<你的用户名>/<仓库名>/main/treasury_curves.json'
];
```

之后报告点「生成国债数据」即优先读 GitHub（raw 带 CORS 头，双击打开 HTML 即可用，无需任何本地代理）；
GitHub 取不到时自动回退中债官网直连（需 start_cb_proxy.bat 本地代理兜底）。

## 手动更新

任何时候都可以到仓库 Actions → 每月自动更新国债曲线数据 → Run workflow 立即刷新数据
（例如月末补数、节假日顺延后想提前刷新）。
