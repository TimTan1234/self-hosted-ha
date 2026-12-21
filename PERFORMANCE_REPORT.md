# 智能家居项目性能优化报告

## 结论与环境

已完成自动化规则分发、连续调光队列、设备发现、状态事件队列和 live transcript 保存顺序的优化，并完成后端全量回归。优化前后基准都在 Windows 11、CPython 3.13.17 上用同一脚本执行；HA 只使用绑定 `127.0.0.1` 的 FakeHA，日志基准只写临时 SQLite。所有 `HA_REAL_*` 和 `HA_HOME_CONTROL_CONFIRM` 环境变量在测试子进程中清除，没有连接真实 HA、真实设备或生产配置。

核心局部收益是：1000 条规则中没有监听该实体的事件分发 p50 从 107.58 μs 降到三次优化后运行的中位数 0.26 μs，约 **414 倍**；FakeHA 的 A/B/C 调光场景中，A 的结果 p50 从 123.44 ms 降到 67.69 ms，且 A 在 C 的驱动调用完成前返回的比例从 0/5 提升到 5/5。

这不代表所有真实操作都快了。常规 FakeHA 控制总返回 p50 从 15.59 ms 到 16.04 ms，基本持平；p95/p99 有小幅变慢。调光 A 的响应更早，最新命令 C 的响应没有变快。设备发现优化后扫描和事件循环阻塞均有明显下降。报告将局部热点收益和用户可感知端到端变化分开列出。

优化前原始结果见 [performance_baseline.json](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/performance_baseline.json)，优化后最终脚本的三次原始结果见 [performance_after_queue.json](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/performance_after_queue.json)、[performance_after_queue_repeat1.json](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/performance_after_queue_repeat1.json) 和 [performance_after_queue_repeat2.json](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/performance_after_queue_repeat2.json)。可复跑脚本是 [performance_benchmark.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/performance_benchmark.py)。

## 修改内容

| 文件 | 变更 |
|---|---|
| [engine.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/app/automations/engine.py) | 增加按业务 alias 和触发器顺序维护的反向索引；事件无监听者时跳过规则遍历和状态转换；覆盖注册、替换、移除、热重载、别名删除和重新验证。重建索引时按 runtime 字典顺序，保持已有触发顺序。 |
| [actions.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/app/core/actions.py) | 连续动作采用每 alias 一个 worker，保留一个在途和一个 latest-wins 待发请求。每个调用在自身驱动操作与日志完成后返回，后续队列独立处理；处理取消、驱动异常、删除后别名复用和停机清理。返回结构与普通动作路径不变。 |
| [main.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/app/main.py) | 关停时在事件总线及数据库关闭前等待 ActionService 清理 lane worker。 |
| [discovery.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/app/core/discovery.py) | 避免为每个候选复制全部 alias 集合；缓存同一轮扫描的 area 到 room 匹配；共享候选排序结果；候选签名改用 tuple，减少扫描内中间对象。 |
| [state_store.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/app/core/state_store.py) | held state 队列由 list 改为 deque，按顺序释放时使用 O(1) `popleft()`，避免长队列反复 `pop(0)` 的 O(n²) 移动。 |
| [live.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/app/assistant/live.py) | 在发送既有 `turn_complete` WebSocket 帧前保存最终 transcript。帧内容和顺序不变，正常写入时客户端收到完成帧后立即查询历史不会再撞到暂时 404。 |
| [performance_benchmark.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/performance_benchmark.py) | 新增可复跑基准，覆盖规则规模/命中密度、规则重载、发现候选、SQLite、FakeHA 控制尾延迟、调光 A/B/C、event loop lag、重连 snapshot 和 Python 分配；含本地地址及结果正确性断言。 |
| [test_performance_regressions.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/test_performance_regressions.py) | 新增 13 项确定性测试，覆盖 A/B/C、跨设备并行、取消、异常、别名复用、shutdown、自动化多触发器顺序、disabled 状态维护和重验证顺序。 |
| [test_automations_backlog.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/test_automations_backlog.py)、[test_phase5.py](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/test_phase5.py) | 修复 Windows 测试环境兼容：规则 mtime 推进至少 1 秒、忽略 CRLF/LF 差异、使用平台对应 venv 路径，并只在 POSIX 校验 POSIX 文件权限位。 |

SQLite 的写入语义和实现没有修改：基准显示单次写入在毫秒范围，而并发测试受本机尾延迟影响很大；为保持提交确认和日志可靠性，本轮没有引入异步批量队列。

## 优化前后实测

除 held 队列外，表中“优化后”数值是同一脚本三次独立优化后运行结果的中位数；每次规则、发现和普通控制路径都执行脚本内正确性断言。held 队列行在同一进程中以 20,000 项分别重放旧 list `pop(0)` 路径和当前 StateStore deque 路径，各重复 7 次并核对释放数量。时间单位为 μs 或 ms，按列标明。自动化为小型同步微基准的轮次平均分位数，SQLite 和 FakeHA 请求路径有 100 个样本，调光 A/B/C 有 5 个样本。

| 工作负载 | 优化前 p50 / p95 / p99 | 优化后 p50 / p95 / p99 | p50 倍数 |
|---|---:|---:|---:|
| 自动化：1000 条规则、实体已映射但无相关监听者（μs） | 107.58 / 111.87 / 111.87 | 0.26 / 0.34 / 0.34 | **413.8×** |
| 自动化：1000 条规则、1 条相关规则（μs） | 114.83 / 124.51 / 124.51 | 4.96 / 6.47 / 6.47 | **23.2×** |
| 自动化：1000 条规则密集命中（μs） | 107,306.90 / 108,928.10 / 108,928.10 | 5,273.80 / 7,688.60 / 7,688.60 | **20.3×** |
| 自动化：1000 个 alias、同一实体（μs） | 181,556.40 / 203,397.80 / 203,397.80 | 4,767.40 / 5,019.10 / 5,019.10 | **38.1×** |
| StateStore held 队列：20,000 项释放（ms；同进程重放旧 list 算法对照） | 24.82 / 38.73 / 38.73 | 2.69 / 3.22 / 3.22 | **9.2×** |
| 设备发现：5000 候选、1 个房间，重复扫描（ms） | 387.87 / 515.81 / 515.81 | 80.99 / 85.73 / 85.73 | **4.8×** |
| 设备发现：5000 候选、10 个房间，重复扫描（ms） | 567.99 / 1,077.58 / 1,077.58 | 82.21 / 85.87 / 85.87 | **6.9×** |
| 设备发现：5000 候选、50 个房间，重复扫描（ms） | 969.50 / 1,667.42 / 1,667.42 | 119.91 / 140.40 / 140.40 | **8.1×** |
| FakeHA 驱动调用（ms） | 13.33 / 14.58 / 18.20 | 13.55 / 18.06 / 20.23 | 0.98× |
| SQLite 活动写入（ms） | 1.71 / 3.01 / 3.48 | 2.44 / 3.90 / 4.64 | 0.70× |
| ActionService 总返回（ms） | 15.59 / 17.10 / 22.07 | 16.04 / 20.99 / 23.29 | 0.97× |
| WSHub 入队延迟（ms） | 13.29 / 14.50 / 17.99 | 13.43 / 17.93 / 20.18 | 0.99× |

设备发现单次首次扫描和事件循环直接阻塞如下。重复扫描数值如上。首次扫描和重复扫描都在 5000 个候选、tracemalloc 开启的条件下测量；三次优化后结果相对集中。

| 5000 候选发现数据 | 优化前首次扫描 | 优化后首次扫描中位数 | 优化前事件循环阻塞 | 优化后事件循环阻塞中位数 | 阻塞改善 |
|---|---:|---:|---:|---:|---:|
| 1 个房间 | 393.29 ms | 98.51 ms | 287.45 ms | 15.21 ms | 18.90× |
| 10 个房间 | 856.92 ms | 97.85 ms | 255.98 ms | 13.77 ms | 18.58× |
| 50 个房间 | 1,010.03 ms | 107.34 ms | 366.19 ms | 23.56 ms | 15.55× |

调光使用固定 50 ms 的 FakeHA `call_service` 延迟：

| 请求 | 优化前 p50 / p95 / p99 | 优化后 p50 / p95 / p99 | 实测结果 |
|---|---:|---:|---|
| A：在途请求，后面又提交 B、C（ms） | 123.44 / 126.44 / 126.44 | 67.69 / 70.25 / 70.25 | p50 约 **1.82×** 更快；5/5 次在 C 驱动完成前返回 |
| B：被 C 替代（ms） | 12.50 / 13.92 / 13.92 | 11.88 / 14.26 / 14.26 | 5/5 次 `superseded=true` |
| C：最终亮度请求（ms） | 123.47 / 126.48 / 126.48 | 133.77 / 136.94 / 136.94 | p50 约慢 8%；仍是最终落地请求 |

所有 5 次 A/B/C 负载均只向 FakeHA 发出 A、C 两个驱动调用，B 被合并，最终 brightness 正确为 217。ActionService 普通开关控制没有直接经过调光 lane；其端到端 p95/p99 不改善，优化后尾部更高，不能宣称普遍的控制体验提升。

SQLite 使用临时文件，每种模式 100 次，优化前后均确认 200 行写入。优化后顺序写 p50 为 2.44 ms，并发调用 p50 为 4.66 ms。该路径未改代码，单写入仍在数毫秒范围；没有证据证明安全的批量写入会改善完整请求，因此维持同步提交语义。

## CPU、内存和事件循环

| 指标 | 优化前 | 优化后 | 解释 |
|---|---:|---:|---|
| 整个基准进程 CPU 时间 | 23.34 s | 3.84 s | 最终脚本三次运行中位数减少约 83%；包含新增 held 队列对照工作负载，属于合成基准进程数据。 |
| 整个基准耗时 | 26.81 s | 6.35 s | 最终脚本三次运行中位数减少约 76%；不能视为生产进程固定节省比例。 |
| FakeHA 100 次普通控制的进程 CPU 时间 | 234 ms | 344 ms | 该子负载反而高约 47%；调光 lane worker 增加调度工作量，需在低负载机器继续测量。 |
| 1000 条规则引擎构建保留 Python 分配 | 1,515,932 B | 1,625,924 B | 反向索引增加约 110 KB（7.3%），换取事件分发局部加速。 |
| FakeHA 控制路径 tracemalloc 峰值 | 285,411 B | 285,525 B | 增加约 0.04%。 |
| 5000 候选、50 房间发现扫描 tracemalloc 峰值 | 7,077,924 B | 7,123,399 B | 增加约 0.6%，减少重复集合和排序计算。 |
| FakeHA 控制事件循环 lag p50 / p95 / p99 | 1.80 / 14.45 / 15.06 ms | 2.07 / 14.77 / 15.22 ms | 三项变化都小于 0.3 ms，接近持平。 |

内存数据来自 `tracemalloc` 的 Python 分配，不是进程 RSS。测试环境同一时段存在较高系统负载；报告保留单次原始 JSON，以免中位数掩盖离散度。

## 测试结果

最终后端全量命令：

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest tests/ -q -rfEs -p no:cacheprovider -o faulthandler_timeout=90
```

命令由 Python 子进程 `timeout=600` 包裹，并在启动前清除了 `HA_REAL_*` 和 `HA_HOME_CONTROL_CONFIRM`。结果为 **1196 passed、0 failed、15 skipped**，总耗时 456.76 秒；最终日志见 [pytest_final.log](/C:/Users/yinuo/Documents/self-hosted-ha/backend/tests/pytest_final.log)。15 个跳过项为 14 个真实 HA 测试和 1 个真实充电器 MOCK E2E 测试，按用户约束未运行。

性能专项回归为 **13 passed、0 failed、0 skipped**；含 A/B/C 阻塞客户端、取消和异常恢复、设备删除后别名复用、lane 关停，以及自动化顺序、disabled `for_` / predicate 维护和重验证顺序。自动化热重载文件另有专项 29 项通过。测试未连接真实 HA。

第一轮全量回归曾报 14 个失败，最终复核后分别定位为 Windows mtime 粒度、POSIX 路径和权限断言、CRLF/LF 比较、completion 帧后的保存竞态，以及本机负载下 discovery 延时阈值。相应修复已纳入代码或测试兼容性修正，第二轮全量回归全部通过。优化前全量基线曾在 300 秒时被终止于约 84%，日志没有完整 traceback；因此不将它伪报为完整前后测试统计。

## 剩余瓶颈、风险和回退

- **剩余瓶颈：** 设备发现的扫描 p50 已下降，但高房间数量和大候选集仍会阻塞事件循环十几到几十毫秒；可继续剖析 `_recompute()` 的候选对象构建。FakeHA 普通控制 p95/p99 仍有几毫秒抬升，建议在空闲 Windows/Linux 主机上重复控制链路，并拆分 HA 往返、SQLite 写入和 WS 入队。
- **SQLite：** 单次提交 p50 约 2–3 ms；当前没有批量日志实现，因而没有引入丢失确认日志或延迟广播风险。后续若试验批量化，必须保留写入确认、顺序、队列满处理、锁错误和停机排空测试。
- **兼容性风险：** API 字段和 WebSocket 消息内容未改；`turn_complete` 原顺序保留，但发送前新增一次保存等待。若 SQLite 写入失败，现有处理仍记录异常并继续发帧，因而仅在正常写入时保证 history 可立即读取。
- **索引内存：** 每千条规则约新增 110 KB Python 保留分配。触发密集的规则仍需执行相应规则，故局部收益小于“无监听者”场景。
- **回退方法：** 分别回退 `engine.py` 的索引与 dispatch hunk、`actions.py` 和 `main.py` 的 lane worker/关停 hunk、`discovery.py` 的查找与排序 hunk、`state_store.py` 的 deque hunk、`live.py` 的保存顺序 hunk；保留平台兼容测试修正。逐项回退后运行后端全量测试。未创建 Git commit 或 push。
