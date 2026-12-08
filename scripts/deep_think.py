#!/usr/bin/env python3
# 深度思考（在 GitHub Actions 里云端计算）：照 GitHub 上星标最多的彩票预测项目 zepen/predict_Lottery_ticket 的做法，
# 用它同样的 TensorFlow 2.15 + tensorflow-addons 0.23 搭模型、训练、预测，结果写进 web/data/deep-ssq.json、deep-dlt.json。
# 训练、预测、思考过程的文字和自我检查都在这里（云端）完成，网页只把结果照原样显示出来，不在手机上计算：
# 同一份开奖数据，所有设备看到的结果完全一样；开出新一期后，工作流（接力循环）重新计算。
# 原项目的做法（config.py、modeling.py、run_train_model.py、run_predict.py）：
#   数据：500.com 全部历史，新的一期在前；号码减 1 当类别
#   样本（create_data）：第 i 行是答案，后面 3 行（更早的 3 期，新的在前）是输入；样本数 = 期数 − 4
#   划分：前 70%（最近的开奖）训练，后 30%（更早的开奖）检验
#   红球（LstmWithCRFModel）：嵌入 32 → 每个位置一个 LSTM(32) → 跨位置 LSTM(32) → 全连接 → CRF（负对数似然），维特比解码
#   蓝球：双色球用 SignalLstmModel（嵌入 32 → 三层 LSTM(32)，最后一层写了循环 dropout 0.2 → softmax，交叉熵），取概率最高的号；
#         大乐透和红球一样用 LstmWithCRFModel（2 个位置）
#   训练：tf.compat.v1 图模式，AdamOptimizer（学习率 0.001，β1 0.9，β2 0.999，ε 1e-8），每次 1 个样本，按顺序（从新到旧）学 1 轮，不设种子
#   检验：按位置对号；预测：输入最近 3 期
# 唯一的补充：维特比解码万一给出重复的号（原项目不处理），重新训练一次（最多 5 次），网页上必须是有效的一注
import hashlib  # 算法版本号（代码和依赖的散列）
import json  # 读写 JSON
import os  # 环境变量
import sys  # 退出码
import warnings  # 关掉无关的警告
from datetime import date, datetime, timedelta, timezone  # 日期
from decimal import ROUND_HALF_UP, Decimal  # 四舍五入（Python 的 round 是“银行家舍入”，6.25 会变成 6.2）
from pathlib import Path  # 文件路径

ROOT = Path(__file__).resolve().parent.parent  # 仓库根目录
DATA = ROOT / "web" / "data"  # 开奖数据和结果所在的目录
GAMES = {  # 两种彩票：名字、红球（个数、最大号）、蓝球（个数、最大号）、开奖的星期（周一为 0）
    "ssq": {"name": "双色球", "red": (6, 33), "blue": (1, 16), "weekdays": (1, 3, 6)},  # 周二、四、日
    "dlt": {"name": "大乐透", "red": (5, 35), "blue": (2, 12), "weekdays": (0, 2, 5)},  # 周一、三、六
}
WINDOWS = 3  # 原项目 config.py：windows_size
EMBEDDING, HIDDEN, LAYERS, EPOCHS = 32, 32, 1, 1  # 嵌入维数、LSTM 维数、层数、训练轮数
SPLIT = 0.7  # 训练集比例（train_test_split）
ADAM = {"learning_rate": 0.001, "beta1": 0.9, "beta2": 0.999, "epsilon": 1e-08}  # Adam 的参数
ATTEMPTS = 5  # 维特比解码出现重号时最多训练几次


def load_tf():  # 需要计算时才载入 TensorFlow（要几秒钟）；结果已是最新时不载入，工作流每 5 分钟检查一次很快就结束
    global np, tf, crf_decode, crf_log_likelihood  # 下面的函数用到的模块
    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")  # 不输出 TensorFlow 的日志
    warnings.filterwarnings("ignore")  # 不输出弃用提醒
    import numpy as np  # 数值计算
    import tensorflow as tf  # 原项目用的 TensorFlow
    from tensorflow_addons.text.crf import crf_decode, crf_log_likelihood  # 原项目用的 CRF
    tf.compat.v1.disable_eager_execution()  # 原项目：TF 1.x 兼容的图模式


def algo_version():  # 算法版本：这个脚本和依赖清单的散列；改了算法或库版本就会重新计算
    h = hashlib.sha256()  # 散列
    for name in ("deep_think.py", "requirements.txt"):  # 脚本、依赖清单
        h.update((ROOT / "scripts" / name).read_bytes())  # 加入内容
    return h.hexdigest()[:12]  # 取前 12 位


def build(kind, S, C):  # 照原项目 modeling.py 搭模型：kind 为 crf（LstmWithCRFModel）或 lstm3（SignalLstmModel）
    g = tf.Graph()  # 每个模型一张图
    with g.as_default():
        if kind == "crf":  # 红球、大乐透蓝球
            inputs = tf.compat.v1.placeholder(tf.int32, [None, WINDOWS, S])  # 前 3 期的号码
            tags = tf.compat.v1.placeholder(tf.int32, [None, S])  # 下一期的号码
            seqlen = tf.compat.v1.placeholder(tf.int32, [None])  # 序列长度（S）
            emb = tf.keras.layers.Embedding(C, EMBEDDING)(inputs)  # 嵌入
            first = tf.convert_to_tensor([tf.keras.layers.LSTM(HIDDEN)(emb[:, :, i, :]) for i in range(S)])  # 每个位置一个 LSTM，看前 3 期
            first = tf.transpose(first, perm=[1, 0, 2])  # 排成（样本, 位置, 32）
            second = None  # 跨位置的 LSTM
            for _ in range(LAYERS):  # layer_size 次（每次都读 first，和原项目一样）
                second = tf.keras.layers.LSTM(HIDDEN, return_sequences=True)(first)
            outputs = tf.keras.layers.Dense(C)(second)  # 每个位置每个号码的分数
            ll, trans = crf_log_likelihood(outputs, tags, seqlen)  # CRF 对数似然和转移矩阵
            loss = tf.reduce_sum(-ll)  # 负对数似然
            pred, _ = crf_decode(outputs, trans, seqlen)  # 维特比解码
            feed = lambda x, y: {inputs: [x], tags: [y], seqlen: [S]}  # 喂数据的方式
        else:  # 双色球蓝球
            inputs = tf.compat.v1.placeholder(tf.int32, [None, WINDOWS])  # 前 3 期的蓝球
            tags = tf.compat.v1.placeholder(tf.float32, [None, C])  # 下一期蓝球（独热）
            emb = tf.keras.layers.Embedding(C, EMBEDDING)(inputs)  # 嵌入
            x = tf.keras.layers.LSTM(HIDDEN, return_sequences=True)(emb)  # 第一层
            for _ in range(LAYERS):  # layer_size 层
                x = tf.keras.layers.LSTM(HIDDEN, return_sequences=True)(x)
            x = tf.keras.layers.LSTM(HIDDEN, recurrent_dropout=0.2)(x)  # 最后一层（循环 dropout 0.2：训练时没设学习阶段，和原项目一样实际不生效）
            outputs = tf.keras.layers.Dense(C, activation="softmax")(x)  # 每个号码的概率
            loss = -tf.reduce_sum(tags * tf.math.log(outputs))  # 交叉熵
            pred = tf.argmax(outputs, axis=1)  # 概率最高的号
            feed = lambda x, y: {inputs: [[r[0] for r in x]], tags: [np.eye(C)[y[0]]]}  # 喂数据的方式
        train = tf.compat.v1.train.AdamOptimizer(**ADAM).minimize(loss)  # Adam
        init = tf.compat.v1.global_variables_initializer()  # 初始化（Keras 默认，不设种子）
        params = int(sum(np.prod(v.shape) for v in tf.compat.v1.trainable_variables()))  # 参数个数
    return g, {"loss": loss, "train": train, "pred": pred, "init": init, "feed": feed, "params": params}


def create_data(rows):  # 原项目 create_data：第 i 行是答案，后面 3 行是输入（新的在前）
    return [(rows[i + 1:i + 1 + WINDOWS], rows[i]) for i in range(len(rows) - WINDOWS - 1)]


def run_model(kind, S, C, rows):  # 训练一个模型、检验、预测下一期
    cut = int(len(rows) * SPLIT)  # 前 70%（最近的开奖）训练
    train, test = create_data(rows[:cut]), create_data(rows[cut:])  # 训练样本、检验样本
    g, m = build(kind, S, C)  # 搭模型
    with tf.compat.v1.Session(graph=g) as sess:  # 会话
        sess.run(m["init"])  # 初始化
        losses = []  # 每一步的损失
        for _ in range(EPOCHS):  # 1 轮
            for x, y in train:  # 按顺序（从新到旧），每次 1 个样本
                losses.append(float(sess.run([m["loss"], m["train"]], m["feed"](x, y))[0]))  # 训练一步
        pos = hit = 0  # 检验：按位置猜中的个数、猜的号在开奖号里出现的个数
        for x, y in test:  # 用没学过的更早开奖检验
            p = np.array(sess.run(m["pred"], m["feed"](x, [0] * S))).ravel().tolist()  # 预测
            pos += sum(int(a == b) for a, b in zip(p, y))  # 按位置对号
            hit += sum(int(a in y) for a in p)  # 出现在开奖号里
        pred = np.array(sess.run(m["pred"], m["feed"](rows[:WINDOWS], [0] * S))).ravel().tolist()  # 下一期：输入最近 3 期
    head, tail = losses[:100], losses[-100:]  # 训练开始、最后各 100 步
    return {
        "pred": [int(c) + 1 for c in pred],  # 预测的号码（加回 1；按模型输出的顺序）
        "params": m["params"], "train": len(train), "test": len(test),  # 参数个数、训练样本、检验样本
        "lossFirst": round(sum(head) / len(head), 4), "lossLast": round(sum(tail) / len(tail), 4),  # 训练开始和最后的平均损失
        "posRate": round(pos / (len(test) * S), 4), "hitPer": round(hit / len(test), 4),  # 检验：按位置猜中的比例、平均每期出现在开奖号里的个数
    }


def run_ball(kind, S, C, rows):  # 训练到解码结果没有重号为止（最多 5 次）
    for attempt in range(1, ATTEMPTS + 1):  # 第几次
        r = run_model(kind, S, C, rows)  # 训练、检验、预测
        r["attempts"] = attempt  # 训练了几次
        if len(set(r["pred"])) == len(r["pred"]):  # 没有重号
            return r
    return r  # 5 次都有重号：原样给出（网页的自我检查会提示）


def next_draw(latest, weekdays):  # 下一期预计的开奖日期（从最新一期往后找第一个开奖的星期）
    d = date.fromisoformat(latest) + timedelta(days=1)  # 后一天
    while d.weekday() not in weekdays:  # 不是开奖日
        d += timedelta(days=1)  # 再往后
    return d.isoformat()  # 年-月-日


WEEKDAYS = "周一 周二 周三 周四 周五 周六 周日".split()  # 星期的写法（weekday() 的 0～6）


def fixed(x, digits):  # 四舍五入保留几位小数，例如 fixed(6.25, 1) → "6.3"
    return str(Decimal(repr(x)).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))


def think(game, r):  # 写出思考过程（六步）和自我检查：返回 [[小标题, 正文], ...] 和是否通过；网页照原样逐字显示
    (kr, mr), (kb, mb) = game["red"], game["blue"]  # 个数和范围
    R, B, one = r["red"], r["blue"], kb == 1  # 红球、蓝球的结果，蓝球是不是只有一个号
    T, cut = r["count"], r["trainDraws"]  # 总期数、训练用的期数
    nums = lambda v: " ".join(f"{n:02d}" for n in v)  # 号码列表的写法：补零成两位
    pct = lambda x: f"{fixed(x * 100, 1)}%"  # 一位小数的百分比
    nxt = date.fromisoformat(r["next"])  # 下一期预计的开奖日期
    ok = all(len(v) == n and len(set(v)) == n and all(isinstance(x, int) and 1 <= x <= top for x in v)
             for v, n, top in ((R["pred"], kr, mr), (B["pred"], kb, mb)))  # 自我检查：个数、范围、没有重复
    test_blue = (f"蓝球猜中 {pct(B['posRate'])}（理论 {pct(1 / mb)}）" if one else
                 f"蓝球按位置猜中 {pct(B['posRate'])}，平均每期 {fixed(B['hitPer'], 2)} 个（理论 {fixed(kb * kb / mb, 2)} 个）")  # 蓝球的检验成绩
    steps = [
        ["思路", f"为{game['name']}选 1 注：用神经网络模型学习最近 {SPLIT:.0%} 的开奖，红球用 LSTM + CRF 把 {kr} 个号当成一组一起看，"
                 f"蓝球用{'三层 LSTM' if one else '同样的 LSTM + CRF'}；再用更早的 {1 - SPLIT:.0%} 检验成绩，最后预测下一期。"],
        ["数据", f"共 {T:,} 期（{r['first']} 至 {r['last']}），最新第 {r['latest']} 期：红 {nums(r['latestDraw']['red'])}，蓝 {nums(r['latestDraw']['blue'])}。"
                 f"下一期预计 {nxt.month} 月 {nxt.day} 日（{WEEKDAYS[nxt.weekday()]}）开奖。"],
        ["第一步｜整理样本", f"每次拿连续 {WINDOWS} 期的号码（新的一期在前）去推下一期。最近 {cut:,} 期整理出 {R['train']:,} 组训练样本，"
                           f"更早的 {T - cut:,} 期整理出 {R['test']:,} 组检验样本。"],
        ["第二步｜搭建模型", f"红球：每个位置先用 LSTM 记住最近 {WINDOWS} 期的走势，再把 {kr} 个位置连成一串，用 CRF 学号码之间的搭配规律。"
                           f"蓝球：{f'三层 LSTM 看最近 {WINDOWS} 期的变化，算出每个号的概率' if one else f'同样用 LSTM + CRF，把 {kb} 个号连起来看'}。"
                           f"两个模型共约 {fixed((R['params'] + B['params']) / 1e4, 1)} 万个参数。"],
        ["第三步｜训练模型", "从最新一期往前，每组训练样本用 Adam 修正一次参数，全部训练样本学一遍。"],
        ["第四步｜检验成绩", f"训练时红球的误差从开始的 {fixed(R['lossFirst'], 2)} 降到 {fixed(R['lossLast'], 2)}。用没学过的 {R['test']:,} 组样本检验："
                           f"红球按位置猜中 {pct(R['posRate'])}，平均每期 {fixed(R['hitPer'], 2)} 个号出现在开奖号里（理论 {fixed(kr * kr / mr, 2)} 个）；{test_blue}。"],
        ["第五步｜预测下一期", f"把最近 {WINDOWS} 期交给模型：红球用维特比算法找整体得分最高的一组，红 {nums(R['pred'])}；"
                             f"蓝球{'取概率最高的号' if one else '同样取整体得分最高的一组'}，蓝 {nums(B['pred'])}。"],
        ["第六步｜自我检查", "号码个数和范围正确，全部通过。" if ok else "有一项没通过，请再试一次。"],
    ]
    return steps, ok


def run_game(key, version):  # 一种彩票：需要时重新计算，返回是否写了新结果
    game = GAMES[key]  # 规则
    data = json.loads((DATA / f"{key}.json").read_text("utf-8"))  # 开奖历史（新的在前）
    draws = data["draws"]  # 每期：[期号, 日期, 红球, 蓝球]
    out = DATA / f"deep-{key}.json"  # 结果文件
    if out.exists():  # 已有结果
        old = json.loads(out.read_text("utf-8"))  # 读出来
        if old.get("latest") == draws[0][0] and old.get("count") == len(draws) and old.get("algo") == version:  # 数据和算法都没变
            print(f"{game['name']}：深度思考已是最新（第 {draws[0][0]} 期）")  # 提示
            return False  # 不用重算
    if "tf" not in globals():  # 第一次需要计算
        load_tf()  # 载入 TensorFlow
    (kr, mr), (kb, mb) = game["red"], game["blue"]  # 个数和范围
    red = run_ball("crf", kr, mr, [[n - 1 for n in d[2]] for d in draws])  # 红球：LSTM + CRF
    blue = run_ball("crf" if kb > 1 else "lstm3", kb, mb, [[n - 1 for n in d[3]] for d in draws])  # 蓝球：一个号用三层 LSTM，两个号用 LSTM + CRF
    result = {
        "game": key, "name": game["name"], "algo": version,  # 彩种、算法版本
        "latest": draws[0][0], "count": len(draws), "first": draws[-1][1], "last": draws[0][1],  # 用到的数据：最新期号、期数、起止日期
        "latestDraw": {"red": draws[0][2], "blue": draws[0][3]}, "next": next_draw(draws[0][1], game["weekdays"]),  # 最新一期的号码、下一期预计的开奖日期
        "trainDraws": int(len(draws) * SPLIT), "testDraws": len(draws) - int(len(draws) * SPLIT),  # 训练、检验用的期数
        "red": red, "blue": blue,  # 红球、蓝球的结果
        "computed": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M"),  # 计算时间（北京时间）
    }
    result["steps"], result["ok"] = think(game, result)  # 思考过程和自我检查也在云端写好
    tmp = out.with_suffix(".tmp")  # 先写到临时文件
    tmp.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")  # 写入
    tmp.replace(out)  # 再一次换上：写到一半被中断（例如超时）也不会留下半个文件
    print(f"{game['name']}：第 {draws[0][0]} 期之后的深度思考已算好：红 {red['pred']} 蓝 {blue['pred']}")  # 提示
    return True


def main():  # 两种彩票都检查一遍
    version = algo_version()  # 算法版本
    for key in GAMES:  # 每种彩票
        run_game(key, version)  # 需要时重新计算
    return 0  # 成功


if __name__ == "__main__":  # 直接运行时
    sys.exit(main())  # 退出码：出错时 Python 自己会以非零退出
