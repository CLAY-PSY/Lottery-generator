#!/usr/bin/env python3
# 云端给网页的结论：按 deep_think.py 算好的结果，写下一期的期号、模型的说法，并做自我检查。
# 网页从云端读取开奖历史和这份结果，核对两边对得上，再给出号码（获取数据 → 核对数据 → 核对号码 → 读取预测 → 自我检查）。
# 这里只管结论的写法，不碰模型：改了这个文件，云端只按已经算好的结果重写，不重新训练，号码不变。


def next_issue(latest, next_date):  # 下一期的期号：同一年加 1，跨年从 001 开始
    return str(int(latest) + 1) if next_date[:4] == latest[:4] else next_date[:4] + "001"


def summary(game, r):  # 返回要写进结果文件的字段：下一期的期号、模型、自我检查是否通过
    (kr, mr), (kb, mb) = game["red"], game["blue"]  # 个数和范围
    ok = all(len(v) == n and len(set(v)) == n and all(isinstance(x, int) and 1 <= x <= top for x in v)
             for v, n, top in ((r["red"]["pred"], kr, mr), (r["blue"]["pred"], kb, mb)))  # 自我检查：个数、范围、没有重复
    return {
        "nextIssue": next_issue(r["latest"], r["next"]),  # 预测的是哪一期
        "model": "红球 LSTM + CRF，蓝球三层 LSTM" if kb == 1 else "红球、蓝球都用 LSTM + CRF",  # 用的神经网络
        "ok": ok,  # 自我检查
    }
