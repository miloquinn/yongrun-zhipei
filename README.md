# 订单助手

学校在平台下过单，配送员工还得重新录入和核账。订单助手把平台表格和客户文字整理成可审核的订单，沿用原流水号，让员工集中核价、单独处理分歧，再跟踪采购、分拣和每次签收。

## 三分钟实操与复验

安装下方 Python 依赖后，在根目录执行 `.venv/bin/python -m tools.verify_demo`。脚本在临时库中走实际接口，重新读取导出的 Excel，任何断言失败都会以非零状态退出。脚本复验合成订单与履约场景。视频前段的手写单和企业表格来自另一次授权实测，原件未随代码分发。

| 视频位置 | 员工看到什么 | 怎样复验 |
|---|---|---|
| 00:00 手写订单 | 便签识别出 8 行，大排按片订、按斤计价，需人工复核 | server/vision.py 与 ReviewDeskModal.tsx，外部识别需单独配置和许可 |
| 00:26 文字转单 | 一条留言匹配 3 行商品，整单查看 | 检查商品匹配结果 |
| 00:39 阳光平台实测 | 脱敏副本 286 行，跳过 34 行已发货，252 行归为 29 单 | server/main.py 的 process_upload，仅预览 |
| 00:51 规格复核 | 800 克一包换 400 克两包，核算单价 28.625 元，合计 57.25 元 | 400 克为演练规格。node test_pack.cjs 与 test_fulfil.py 的 test_package_conversion 验证换算和人工复核 |
| 00:58 阳光导入 | 24 列原表，30 行归入 3 单 | 预览不落单，重复导入新增 0 单，核对流水号与用餐对象 |
| 01:10 集中核价 | 两单只差档案价，另一单有 0.01 元尾差 | 从导出表回读 20 行共 690 元。尾差未处理时提交被拒，旧版本重复确认返回 409 |
| 01:40 白条采购 | 明日要 40 斤五花肉，整买两头、买一头加补购、按部位买分别估算 3776、2201.28、712 元 | 接口确认明日需求，再用 `node test_pork.cjs` 独立核算方案 |
| 02:11 欠货再配送 | 10 袋土豆先送 6 袋，补送 4 袋 | 拒绝超量签收，按原单回读两张签收凭据 |

白条测算按部位扣除库存与到货。每增加半头，整猪支出增加，未满足部位的补购支出减少。各部位缺口归零时成本斜率才会变化，因此只需比较边界及这些变化点两侧的半头档位。测试用 1000 组输入逐档穷举交叉核对。报价缺失时不标最低价，零出成部位仍需补购。按部位采购以货源充足为前提。

## 本机运行

提交包已附前端构建产物。有 Python 环境时可跳过 npm 构建，安装 Python 依赖后执行下方最后一条命令。选择预载模式可直接验证两单集中核价、一单尾差留审、三种白条方案和两次签收。

在仓库根目录使用 Python 3.12、Node.js 24 和 npm。首次安装依赖需要网络。

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
(cd frontend && npm ci && npm run build)
.venv/bin/python -m tools.rehearse
```

按提示设置临时密码，打开 [本机工作台](http://127.0.0.1:18796/#/home)，工号为 `demo`。将终端打印路径下的「阳光订单.xlsx」拖进阳光导入。每次启动创建一个独立临时库，预置明日的猪肉需求以及欠货已到仓的订单。用 Ctrl+C 退出后临时文件清除。加 `--preload` 可预载三单直接核价，端口占用时可加 `--port 18797`。详见[双人演示稿](比赛演示.md)。

持久运行可用 `ORDER_DB=./work.sqlite ORDER_SKIP_EXAMPLES=1 .venv/bin/python -m uvicorn server.main:app --host 127.0.0.1 --port 18791`，首次在本机创建管理员。仅供单组织原型验证，未接企业生产系统。使用独立浏览器配置，避免不同本机实例共享登录 Cookie。

## 实现和验证

React 19、TypeScript、Vite 负责界面，FastAPI、Pydantic 和 SQLite 负责权限和业务校验，openpyxl 读写表格，Pillow 处理图片。版本见 requirements.txt 和 frontend/package-lock.json。演练模式关闭远程模型，文字规则、表格、核价、白条和再配送可离线运行。图片识别另需在获准的环境配置 ORDER_ALLOW_EXTERNAL=1 和 ORIGO_API_KEY，禁止发送未经授权的业务资料。

沿用基础订单、商品档案、账号与履约能力。本轮完善纯档案价差的集中核准和并发复核、白条与部位补购比价、再配送衔接和分批签收凭据。估算使用模拟参考价，未计余货收益、加工费和配送费。当前分批仅支持一张订单中一个商品延期。

| 业务问题 | 实现入口 | 可复核证据 |
|---|---|---|
| 客户文字如何转成档案商品 | server/main.py、server/matching.py、frontend/src/pages/NewOrderPage.tsx | test_orders.py、test_review.py |
| 同一批价差如何处理 | server/ledger.py、frontend/src/pages/OrdersPage.tsx | test_fulfil.py 的 test_price_review 验证跨单、改价、混合异常和重复提交 |
| 怎样避免只为一个部位多买整猪 | server/operations.py、frontend/src/utils/porkMath.ts | test_pork.cjs 对比三种估算、缺报价和舍入 |
| 缺货后如何只补送欠货 | server/fulfil.py、frontend/src/pages/FulfilPages.tsx | test_fulfil.py 的 test_split_redelivery 复核库存与两次签收 |

```sh
.venv/bin/python -m unittest discover -q
node test_pork.cjs
node test_workflow.cjs
node test_pack.cjs
.venv/bin/python -m tools.verify_demo
(cd frontend && npm run build)
```

## 数据边界

演练表格完全合成。系统原样保留上传的学校、价格、流水号和备注，公开展示前须另行处理。固定倍率改价可以反推原价。不得把企业表格、客户截图、数据库、账号配置或密钥放入提交包。
