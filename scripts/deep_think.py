#!/usr/bin/env python3
# 深度思考（在 GitHub Actions 里云端计算）：照 GitHub 上星标最多的彩票预测项目 zepen/predict_Lottery_ticket 的做法，
# 用它同样的 TensorFlow 2.15 + tensorflow-addons 0.23 搭模型、训练、预测，结果写进 web/data/deep-ssq.json、deep-dlt.json。
# 训练、预测在这里，给网页的结论（下一期的期号、模型的说法、自我检查）在 deep_text.py，都在云端完成；
# 网页不计算，只从云端获取开奖历史和这份结果，核对两边对得上，再给出号码：
# 同一份开奖数据，所有设备看到的结果完全一样；开出新一期后，工作流（接力循环）重新计算。
# 只改了结论的写法（deep_text.py）时，按已经算好的结果重写，不重新训练，号码不变。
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
from pathlib import Path  # 文件路径

ROOT = Path(__file__).resolve().parent.parent  # 仓库根目录
sys.path.insert(0, str(ROOT / "scripts"))  # 从这个脚本所在的目录载入 deep_text（用 python -I 等隔离方式运行时也找得到）
from deep_text import summary  # noqa: E402  给网页的结论和自我检查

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


def file_version(*names):  # 几个文件内容的散列（取前 12 位）
    h = hashlib.sha256()  # 散列
    for name in names:  # 每个文件
        h.update((ROOT / "scripts" / name).read_bytes())  # 加入内容
    return h.hexdigest()[:12]  # 取前 12 位


def algo_version():  # 算法版本：这个脚本和依赖清单的散列；改了模型或库版本就会重新训练
    return file_version("deep_think.py", "requirements.txt")


def text_version():  # 结论写法的版本：deep_text.py 的散列；只改了写法时按已算好的结果重写，不重新训练
    return file_version("deep_text.py")


SAME_MODEL = {"5daffd990d0a", "345e322c45b8", "ec83fdef1c2f"}  # 模型完全一样的旧算法版本：只是这个脚本里写文字、做检查的部分改了，散列变了，但不用重新训练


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
            pos += sum(int(a == b) for a, b in zip(p, y, strict=True))  # 按位置对号（个数一定相同）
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


def load_draws(key, game):  # 读出开奖历史并检查：格式、期号、日期、号码个数和范围（工作流里刚校验过，这里再查一遍，坏数据不进模型）
    data = json.loads((DATA / f"{key}.json").read_text("utf-8"))  # 开奖历史（新的在前）
    draws = data.get("draws") if isinstance(data, dict) else None  # 每期：[期号, 日期, 红球, 蓝球]
    if not isinstance(draws, list) or len(draws) < 1000:  # 期数太少说明文件有问题
        raise ValueError(f"{game['name']}的开奖历史不完整")
    (kr, mr), (kb, mb) = game["red"], game["blue"]  # 个数和范围
    for row in draws:  # 每一期
        ok = isinstance(row, list) and len(row) == 4 and isinstance(row[0], str) and isinstance(row[1], str)  # 四项：期号、日期是文字
        ok = ok and len(row[0]) == 7 and row[0].isdigit() and len(row[1]) == 10  # 期号 7 位数字，日期 年-月-日
        ok = ok and all(isinstance(v, list) and len(v) == n and len(set(v)) == n and all(type(x) is int and 1 <= x <= top for x in v)
                        for v, n, top in ((row[2], kr, mr), (row[3], kb, mb)))  # 号码个数、范围、不重复
        if not ok:  # 有一期不对
            raise ValueError(f"{game['name']}的开奖历史格式不对：{str(row)[:80]}")
    date.fromisoformat(draws[0][1])  # 最新一期的日期要能解析（算下一期的日期用）
    return draws


def load_result(out, name):  # 读出上次的结果；文件坏了（读不出、不是 JSON）就当作没有，重新计算
    if not out.exists():  # 还没有结果
        return None
    try:  # 尝试读
        old = json.loads(out.read_text("utf-8"))  # 读出来
    except (OSError, ValueError) as error:  # 读不出或不是 JSON
        print(f"{name}：上次的结果文件坏了（{error}），重新计算")  # 提示
        return None
    return old if isinstance(old, dict) else None  # 不是对象也当作没有


def save(out, result):  # 写入结果文件
    tmp = out.with_suffix(".tmp")  # 先写到临时文件
    tmp.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")  # 写入
    tmp.replace(out)  # 再一次换上：写到一半被中断（例如超时）也不会留下半个文件


def run_game(key, version, text):  # 一种彩票：需要时重新计算，返回是否写了新结果
    game = GAMES[key]  # 规则
    draws = load_draws(key, game)  # 开奖历史（新的在前，已检查）
    out = DATA / f"deep-{key}.json"  # 结果文件
    old = load_result(out, game["name"])  # 上次的结果（没有或坏了是 None）
    if old:  # 已有结果
        if old.get("latest") == draws[0][0] and old.get("count") == len(draws) and old.get("algo") in {version, *SAME_MODEL}:  # 数据和模型都没变
            if old.get("algo") == version and old.get("text") == text:  # 写法也没变
                print(f"{game['name']}：深度思考已是最新（第 {draws[0][0]} 期）")  # 提示
                return False  # 不用重算
            try:  # 按已经算好的结果重写结论（号码不变）
                rewritten = {**old, "algo": version, "text": text, **summary(game, old)}  # 记下新版本，结论按新写法
            except (KeyError, TypeError, ValueError) as error:  # 上次的结果缺了东西：重新计算
                print(f"{game['name']}：上次的结果不完整（{error!r}），重新计算")  # 提示
            else:  # 重写成功
                rewritten.pop("steps", None)  # 去掉旧版写好的思考过程（现在由网页按核对结果写）
                save(out, rewritten)  # 写入
                print(f"{game['name']}：结论已按新的写法重写（第 {draws[0][0]} 期，号码不变）")  # 提示
                return True
    if "tf" not in globals():  # 第一次需要计算
        load_tf()  # 载入 TensorFlow
    (kr, mr), (kb, mb) = game["red"], game["blue"]  # 个数和范围
    red = run_ball("crf", kr, mr, [[n - 1 for n in d[2]] for d in draws])  # 红球：LSTM + CRF
    blue = run_ball("crf" if kb > 1 else "lstm3", kb, mb, [[n - 1 for n in d[3]] for d in draws])  # 蓝球：一个号用三层 LSTM，两个号用 LSTM + CRF
    result = {
        "game": key, "name": game["name"], "algo": version, "text": text,  # 彩种、算法版本、结论写法的版本
        "latest": draws[0][0], "count": len(draws), "first": draws[-1][1], "last": draws[0][1],  # 用到的数据：最新期号、期数、起止日期
        "latestDraw": {"red": draws[0][2], "blue": draws[0][3]}, "next": next_draw(draws[0][1], game["weekdays"]),  # 最新一期的号码、下一期预计的开奖日期
        "trainDraws": int(len(draws) * SPLIT), "testDraws": len(draws) - int(len(draws) * SPLIT),  # 训练、检验用的期数
        "red": red, "blue": blue,  # 红球、蓝球的结果
        "computed": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M"),  # 计算时间（北京时间）
    }
    result.update(summary(game, result))  # 给网页的结论和自我检查也在云端写好
    save(out, result)  # 写入
    print(f"{game['name']}：第 {draws[0][0]} 期之后的深度思考已算好：红 {red['pred']} 蓝 {blue['pred']}")  # 提示
    return True


def main():  # 两种彩票都检查一遍
    version, text = algo_version(), text_version()  # 算法版本、文字版本
    for key in GAMES:  # 每种彩票
        run_game(key, version, text)  # 需要时重新计算
    return 0  # 成功


if __name__ == "__main__":  # 直接运行时
    sys.exit(main())  # 退出码：出错时 Python 自己会以非零退出
