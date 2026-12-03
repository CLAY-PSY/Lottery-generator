#!/usr/bin/env python3
# 深度思考（在 GitHub Actions 里离线计算）：读全部开奖历史，算出下一期每个号码开出的概率，结果写进 web/data/deep-ssq.json、deep-dlt.json。
# 网页只读这份结果，不在手机上训练：同一份开奖数据，所有设备看到的结果完全一样；开出新一期后，工作流重新计算。
# 做法（机器学习处理“时间序列 + 表格特征”的标准流程）：
#   1. 特征工程：把开奖整理成“每一期 × 每个号码”的样本，每个样本只用这一期之前的开奖算特征（出现率、遗漏、指数平滑、马尔可夫、关联、分组热度等），不会偷看未来
#   2. 两种模型：逻辑回归（L2 正则，线性、稳定）和梯度提升树（LightGBM，非线性），都输出“这个号码下一期开出”的概率
#   3. 时间序列交叉验证：最近 500 期按时间分 5 折，每折只用之前的开奖训练、预测之后 100 期；梯度提升树的树数用训练段最后 100 期提前停止来定
#   4. 模型融合：在验证结果上找让对数损失最小的权重（逻辑回归、梯度提升树、均匀基准三者加权；模型不比基准好时，权重自然落到基准上）
#   5. 用全部开奖重新训练，算出下一期每个号码的概率，取概率最高的号
# 全程固定种子、单线程、确定性模式：同样的开奖数据和同样的库版本，结果每次完全一样
import hashlib  # 算法版本号（代码和依赖的散列）
import json  # 读写 JSON
import sys  # 退出码
from datetime import date, datetime, timedelta, timezone  # 日期
from pathlib import Path  # 文件路径

import lightgbm as lgb  # 梯度提升树
import numpy as np  # 数值计算
from sklearn.linear_model import LogisticRegression  # 逻辑回归
from sklearn.preprocessing import StandardScaler  # 特征标准化

ROOT = Path(__file__).resolve().parent.parent  # 仓库根目录
DATA = ROOT / "web" / "data"  # 开奖数据和结果所在的目录
GAMES = {  # 两种彩票：名字、红球（个数、最大号）、蓝球（个数、最大号）、开奖的星期（周一为 0）
    "ssq": {"name": "双色球", "red": (6, 33), "blue": (1, 16), "weekdays": (1, 3, 6)},  # 周二、四、日
    "dlt": {"name": "大乐透", "red": (5, 35), "blue": (2, 12), "weekdays": (0, 2, 5)},  # 周一、三、六
}
WINDOWS = (5, 10, 20, 50, 100)  # 出现率的统计窗口（期）
START = 100  # 从第 101 期起做样本（前 100 期只用来算特征）
FOLDS, FOLD_SIZE = 5, 100  # 交叉验证：最近 5 × 100 期
INNER = 100  # 梯度提升树提前停止：训练段最后 100 期做验证
SEED = 2026  # 固定种子
LGB_PARAMS = {  # 梯度提升树的参数：浅树、强正则，适合信号很弱的数据
    "objective": "binary", "learning_rate": 0.03, "num_leaves": 15, "max_depth": 4, "min_data_in_leaf": 300,
    "feature_fraction": 0.8, "lambda_l2": 5.0, "verbosity": -1, "seed": SEED, "deterministic": True,
    "force_row_wise": True, "num_threads": 1,
}
FEATURES = [  # 特征名（写思考过程用）
    "近 5 期出现率", "近 10 期出现率", "近 20 期出现率", "近 50 期出现率", "近 100 期出现率", "全部历史出现率",
    "当前遗漏", "平均遗漏", "欲出几率", "指数平滑（半衰期 5 期）", "指数平滑（半衰期 20 期）",
    "上期是否开出", "上两期是否开出", "邻号", "马尔可夫转移概率", "和上期号码的关联",
    "奇偶", "大小", "区间", "除 3 余数", "同奇偶的热度", "同区间的热度", "同尾数的热度",
]


def algo_version():  # 算法版本：这个脚本和依赖清单的散列；改了算法或库版本就会重新计算
    h = hashlib.sha256()  # 散列
    for name in ("deep_think.py", "requirements.txt"):  # 脚本、依赖清单
        h.update((ROOT / "scripts" / name).read_bytes())  # 加入内容
    return h.hexdigest()[:12]  # 取前 12 位


def features(X):  # 每一期（第 0～N 期，第 N 期是要预测的下一期）每个号码的特征：只用这一期之前的开奖
    N, M = X.shape  # 期数、号码个数
    k = int(X[0].sum())  # 每期开出几个
    p = k / M  # 理论概率
    C = np.vstack([np.zeros((1, M)), np.cumsum(X, axis=0)])  # C[t] = 前 t 期每个号码的出现次数
    n = np.arange(1, M + 1)  # 号码
    groups = [n % 2, ((n - 1) * 3) // M, n % 10]  # 分组：奇偶、区间（三段）、尾数
    F = np.zeros((N + 1, M, len(FEATURES)))  # 特征
    gap = np.zeros(M)  # 当前遗漏
    ew5, ew20 = np.zeros(M), np.zeros(M)  # 指数平滑
    l5, l20 = 0.5 ** (1 / 5), 0.5 ** (1 / 20)  # 衰减系数
    a11, a1, a01, a0 = (np.zeros(M) for _ in range(4))  # 马尔可夫计数：上期开、上期开且这期开、上期没开、上期没开但这期开
    co, occ = np.zeros((M, M)), np.zeros(M)  # 关联计数：上期开出 m、这期开出 n 的次数；m 开出（且有下一期）的次数
    for t in range(N + 1):  # 每一期
        if t >= 1:  # 用上一期更新各项计数
            last = X[t - 1]  # 上一期
            gap = np.where(last == 1, 0, gap + 1)  # 遗漏
            ew5, ew20 = l5 * ew5 + last, l20 * ew20 + last  # 指数平滑
            if t >= 2:  # 上上期 → 上一期的转移
                prev = X[t - 2]  # 上上期
                a1 += prev; a11 += prev * last; a0 += 1 - prev; a01 += (1 - prev) * last  # 马尔可夫计数
                occ += prev; co += np.outer(prev, last)  # 关联计数
        if t == 0:  # 第一期之前没有数据
            continue
        f = F[t]  # 这一期的特征
        for i, w in enumerate(WINDOWS):  # 近 w 期出现率
            lo = max(0, t - w)  # 窗口起点
            f[:, i] = (C[t] - C[lo]) / (t - lo)  # 出现次数 ÷ 期数
        f[:, 5] = C[t] / t  # 全部历史出现率
        f[:, 6] = gap  # 当前遗漏
        avg = (t - C[t]) / (C[t] + 1)  # 平均遗漏
        f[:, 7] = avg  # 平均遗漏
        f[:, 8] = gap / np.maximum(avg, 1e-9)  # 欲出几率 = 当前遗漏 ÷ 平均遗漏
        f[:, 9], f[:, 10] = ew5 * (1 - l5), ew20 * (1 - l20)  # 指数平滑（换算成出现率）
        last = X[t - 1]  # 上一期
        f[:, 11] = last  # 上期是否开出
        f[:, 12] = X[t - 2] if t >= 2 else 0  # 上两期是否开出
        f[:, 13] = np.r_[0, last[:-1]] + np.r_[last[1:], 0]  # 邻号：上期开出了它左右相邻的号几个
        f[:, 14] = np.where(last == 1, (a11 + 1) / (a1 + 2), (a01 + 1) / (a0 + 2))  # 马尔可夫：按上期开没开，下一期开出的比例（拉普拉斯平滑）
        idx = np.flatnonzero(last)  # 上期开出的号码
        f[:, 15] = ((co[idx] + 10 * p) / (occ[idx, None] + 10)).mean(axis=0) / p  # 关联：上期号码带出它的平均提升度（伪样本 10）
        f[:, 16], f[:, 17], f[:, 18], f[:, 19] = n % 2, (n > M / 2).astype(float), groups[1], n % 3  # 号码本身的属性
        recent = C[t] - C[max(0, t - 10)]  # 近 10 期每个号码的出现次数
        for j, g in enumerate(groups):  # 同组号码近 10 期的热度（相对理论值）
            tot = np.bincount(g, weights=recent)  # 每组的出现次数
            size = np.bincount(g)  # 每组有几个号
            f[:, 20 + j] = (tot[g] / size[g]) / (min(10, t) * p)  # 同组平均 ÷ 理论
    return F  # 形状：(期数 + 1, 号码数, 特征数)


def fit_lr(Xtr, ytr):  # 逻辑回归：先标准化，再带 L2 正则拟合
    sc = StandardScaler().fit(Xtr)  # 标准化
    lr = LogisticRegression(C=0.05, max_iter=2000).fit(sc.transform(Xtr), ytr)  # 拟合（lbfgs，确定性）
    return lambda Z: lr.predict_proba(sc.transform(Z))[:, 1]  # 预测函数


def fit_gbm(Xtr, ytr, rounds=None, Xev=None, yev=None):  # 梯度提升树：给了验证集就提前停止，否则按指定的树数
    ds = lgb.Dataset(Xtr, ytr, free_raw_data=False)  # 训练集
    if rounds is None:  # 提前停止
        ev = lgb.Dataset(Xev, yev, reference=ds)  # 验证集
        m = lgb.train(LGB_PARAMS, ds, num_boost_round=1000, valid_sets=[ev], callbacks=[lgb.early_stopping(50, verbose=False)])  # 最多 1000 棵
        return m, max(10, m.best_iteration)  # 模型、最优树数
    m = lgb.train(LGB_PARAMS, ds, num_boost_round=rounds)  # 按指定树数训练
    return m, rounds


def logloss(y, q):  # 对数损失（越小越好）
    q = np.clip(q, 1e-9, 1 - 1e-9)  # 防止 log(0)
    return float(-np.mean(y * np.log(q) + (1 - y) * np.log(1 - q)))


def top_hits(y, q, M, k):  # 每期取概率最高的 k 个号，平均中几个
    Y, Q = y.reshape(-1, M), q.reshape(-1, M)  # 按期排成矩阵
    order = np.lexsort((np.arange(M)[None, :].repeat(len(Q), 0), -Q), axis=1)  # 概率从高到低（一样时号码小的在前）
    return float(np.take_along_axis(Y, order[:, :k], axis=1).sum(axis=1).mean())  # 每期命中个数的平均


def analyze(seqs, k, M):  # 一种球：特征、交叉验证、融合权重、最终预测
    N = len(seqs)  # 期数
    X = np.zeros((N, M))  # 每期每个号码开没开
    for t, nums in enumerate(seqs):  # 每期
        X[t, np.array(nums) - 1] = 1  # 开出的号码记 1
    F = features(X)  # 特征
    p = k / M  # 理论概率
    rows = lambda a, b: (F[a:b].reshape(-1, len(FEATURES)), X[a:b].reshape(-1))  # 第 a～b−1 期的样本
    cv = {"lr": [], "gbm": [], "y": []}  # 验证集上的预测
    best = []  # 每折的最优树数
    for f in range(FOLDS):  # 每一折
        v0 = N - (FOLDS - f) * FOLD_SIZE  # 验证段起点
        Xtr, ytr = rows(START, v0)  # 训练段
        Xin, yin = rows(START, v0 - INNER)  # 训练段去掉最后 100 期（树模型训练用）
        Xev, yev = rows(v0 - INNER, v0)  # 训练段最后 100 期（树模型提前停止用）
        Xva, yva = rows(v0, v0 + FOLD_SIZE)  # 验证段
        cv["lr"].append(fit_lr(Xtr, ytr)(Xva))  # 逻辑回归的预测
        gbm, it = fit_gbm(Xin, yin, None, Xev, yev)  # 树模型
        best.append(it)  # 记下最优树数
        cv["gbm"].append(gbm.predict(Xva, num_iteration=it))  # 树模型的预测
        cv["y"].append(yva)  # 真实结果
    y = np.concatenate(cv["y"])  # 全部验证样本的真实结果
    q_lr, q_gbm = np.concatenate(cv["lr"]), np.concatenate(cv["gbm"])  # 两个模型的验证预测
    q_base = np.full_like(y, p)  # 均匀基准
    best_w, best_ll = (0.0, 0.0, 1.0), logloss(y, q_base)  # 从“全用基准”开始找
    for a in range(21):  # 逻辑回归的权重 0～1（步长 0.05）
        for b in range(21 - a):  # 树模型的权重
            w = (a / 20, b / 20, (20 - a - b) / 20)  # 三个权重（和为 1）
            ll = logloss(y, w[0] * q_lr + w[1] * q_gbm + w[2] * q_base)  # 融合后的对数损失
            if ll < best_ll - 1e-12:  # 更好就记下
                best_w, best_ll = w, ll
    blend = best_w[0] * q_lr + best_w[1] * q_gbm + best_w[2] * q_base  # 融合后的验证预测
    rounds = int(np.median(best))  # 最终树模型的树数：各折最优树数的中位数
    Xall, yall = rows(START, N)  # 全部样本
    lr = fit_lr(Xall, yall)  # 最终逻辑回归
    gbm, _ = fit_gbm(Xall, yall, rounds)  # 最终树模型
    nxt = F[N]  # 下一期的特征
    p_lr, p_gbm = lr(nxt), gbm.predict(nxt)  # 两个模型对下一期的概率
    q = best_w[0] * p_lr + best_w[1] * p_gbm + best_w[2] * p  # 融合后的概率
    q = q * k / q.sum()  # 缩放到每期正好开出 k 个
    wm = best_w[0] + best_w[1]  # 两个模型的权重之和（基准是常数，不影响排序）
    s = (best_w[0] * p_lr + best_w[1] * p_gbm) / wm if wm > 0 else (p_lr + p_gbm) / 2  # 排序用的分数：模型部分；模型都没有权重时（都不比基准好）用两个模型的平均分来排
    order = sorted(range(M), key=lambda i: (-s[i], i))  # 分数从高到低（一样时号码小的在前）
    imp = gbm.feature_importance(importance_type="gain")  # 树模型里各特征的贡献
    top = [FEATURES[i] for i in np.argsort(-imp, kind="stable")[:3]] if imp.sum() > 0 else []  # 贡献最大的 3 项
    return {
        "rows": int(yall.size), "valid": FOLDS * FOLD_SIZE, "trees": rounds,  # 样本行数、验证期数、树数
        "logloss": {"lr": round(logloss(y, q_lr), 5), "gbm": round(logloss(y, q_gbm), 5), "base": round(logloss(y, q_base), 5), "blend": round(best_ll, 5)},  # 验证对数损失
        "hits": {"lr": round(top_hits(y, q_lr, M, k), 3), "gbm": round(top_hits(y, q_gbm, M, k), 3), "blend": round(top_hits(y, blend, M, k), 3), "theory": round(k * k / M, 3)},  # 取前 k 个时平均每期中几个
        "weights": {"lr": best_w[0], "gbm": best_w[1], "base": best_w[2]},  # 融合权重
        "top": top,  # 最有用的特征
        "pick": [order[i] + 1 for i in range(k)],  # 选出的号码（概率从高到低）
        "prob": [round(float(q[order[i]]), 5) for i in range(k)],  # 它们的概率
    }


def next_draw(latest, weekdays):  # 下一期预计的开奖日期（从最新一期往后找第一个开奖的星期）
    d = date.fromisoformat(latest) + timedelta(days=1)  # 后一天
    while d.weekday() not in weekdays:  # 不是开奖日
        d += timedelta(days=1)  # 再往后
    return d.isoformat()  # 年-月-日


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
    chrono = draws[::-1]  # 从早到晚
    (kr, mr), (kb, mb) = game["red"], game["blue"]  # 个数和范围
    result = {
        "game": key, "name": game["name"], "algo": version,  # 彩种、算法版本
        "latest": draws[0][0], "count": len(draws), "first": draws[-1][1], "last": draws[0][1],  # 用到的数据：最新期号、期数、起止日期
        "latestDraw": {"red": draws[0][2], "blue": draws[0][3]}, "next": next_draw(draws[0][1], game["weekdays"]),  # 最新一期的号码、下一期预计的开奖日期
        "features": len(FEATURES), "featureNames": FEATURES, "folds": FOLDS, "foldSize": FOLD_SIZE,  # 特征数、交叉验证设置
        "red": analyze([d[2] for d in chrono], kr, mr), "blue": analyze([d[3] for d in chrono], kb, mb),  # 红球、蓝球
        "computed": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M"),  # 计算时间（北京时间）
    }
    out.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")  # 写入
    print(f"{game['name']}：第 {draws[0][0]} 期之后的深度思考已算好：红 {result['red']['pick']} 蓝 {result['blue']['pick']}")  # 提示
    return True


def main():  # 两种彩票都检查一遍
    version = algo_version()  # 算法版本
    for key in GAMES:  # 每种彩票
        run_game(key, version)  # 需要时重新计算
    return 0  # 成功


if __name__ == "__main__":  # 直接运行时
    sys.exit(main())  # 退出码：出错时 Python 自己会以非零退出
