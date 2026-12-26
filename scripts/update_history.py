#!/usr/bin/env python3
# 抓取双色球、大乐透的全部历史开奖号码，校验后写入 web/data/ssq.json 和 web/data/dlt.json（网页“深度思考”用）
# 数据来源：500.com 提供的开奖 XML（每期一行：期号、开奖号码、开奖时间），比解析网页表格更直接可靠。
# 新开奖按开奖日、期号连续、日期先后检查，已有的历史不允许变化，
# 任何一项不通过就报错，不写入。两种彩票互不影响：一种抓不到或校验不通过时，另一种照常更新，最后再报错。
# 只用 Python 标准库；GitHub Actions 全天每 5 分钟运行一次（工作流里循环调用，一次只抓一轮）。
# 退出码：0 成功（有没有新数据都算）；75 暂时连不上数据源，下一轮再试；1 校验不通过或数据太久没更新
# 安全：只连 https 的 kaijiang.500.com（跳转到别的网站或 http 一律拒绝），下载和解压后的大小都有上限（防止超大文件、压缩炸弹），
# 校验用明确的判断而不是 assert（用 python -O 运行时 assert 会被跳过）
import http.client  # 读到一半断开等网络错误的类型
import json  # 读写 JSON
import re  # 解析 XML 的每一行
import sys  # 退出码
import time  # 重试前等待
import urllib.error  # 拒绝跳转时用的错误类型
import urllib.parse  # 检查跳转地址
import urllib.request  # 下载网页
import zlib  # 解压压缩传输的内容（可以限制解压后的大小）
from datetime import datetime, timezone, timedelta  # 记录更新时间（北京时间）
from pathlib import Path  # 文件路径

HOST = "kaijiang.500.com"  # 唯一允许连接的网站
# 两种彩票：开奖 XML 地址、红球个数和范围、蓝球个数和范围、第一期期号
GAMES = {  # 彩种配置
    "ssq": {"name": "双色球", "url": f"https://{HOST}/static/info/kaijiang/xml/ssq/list.xml", "red": (6, 33), "blue": (1, 16), "first": "2003001",  # 双色球：6 红（1～33）+ 1 蓝（1～16）
            "weekdays": {1, 3, 6}},  # 开奖日：周二、四、日（Python 里周一为 0）
    "dlt": {"name": "大乐透", "url": f"https://{HOST}/static/info/kaijiang/xml/dlt/list.xml", "red": (5, 35), "blue": (2, 12), "first": "2007001",  # 大乐透：5 红（1～35）+ 2 蓝（1～12）
            "weekdays": {0, 2, 5}},  # 开奖日：周一、三、六
}
OUT = Path(__file__).resolve().parent.parent / "web" / "data"  # 输出目录：网站文件夹 web 里的 data
MAX_DOWNLOAD = 8 * 1024 * 1024  # 下载最多 8 MB（现在每个文件约 0.4 MB，压缩后更小）
MAX_XML = 32 * 1024 * 1024  # 解压后最多 32 MB：服务器发来压缩炸弹也不会占满内存
STALE_DAYS = 4  # 平时两种彩票最长隔 3 天开一次奖；连不上时本地最新一期已超过 4 天，说明漏了开奖、连不上太久，要报错（春节休市一周多不开奖，那时连不上也会报错，属于误报，不影响数据）


class TempFail(Exception):  # 暂时连不上数据源（网络问题），这一轮跳过，下一轮再试
    pass


class DataError(Exception):  # 数据校验不通过：不写入，报错退出
    pass


def check(ok, message):  # 校验一项：不满足就报错（不用 assert，python -O 运行时也照样检查）
    if not ok:  # 不满足
        raise DataError(message)  # 报错


class SameSiteRedirect(urllib.request.HTTPRedirectHandler):  # 只允许跳转到同一个网站的 https 地址
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # 服务器要求跳转时
        target = urllib.parse.urlsplit(newurl)  # 跳转的目标
        if target.scheme != "https" or target.hostname != HOST:  # 换成了 http 或者别的网站
            raise urllib.error.HTTPError(newurl, code, f"拒绝跳转到 {newurl}", headers, fp)  # 拒绝（当作连不上，下一轮再试）
        return super().redirect_request(req, fp, code, msg, headers, newurl)  # 同一个网站：照常跳转


OPENER = urllib.request.build_opener(SameSiteRedirect)  # 下载用的打开器（带上面的跳转限制）


def read_limited(resp):  # 读出响应内容，超过上限就报错；压缩的内容边解压边限制大小
    body = resp.read(MAX_DOWNLOAD + 1)  # 最多多读 1 个字节，用来判断是否超限
    check(len(body) <= MAX_DOWNLOAD, f"下载的文件超过 {MAX_DOWNLOAD // 1024 // 1024} MB，数据源可能有变化")  # 太大
    if resp.headers.get("Content-Encoding", "").lower() != "gzip":  # 没有压缩
        return body  # 原样返回
    unzip = zlib.decompressobj(16 + zlib.MAX_WBITS)  # gzip 格式的解压器
    xml = unzip.decompress(body, MAX_XML + 1)  # 解压，最多解出上限多 1 个字节
    check(len(xml) <= MAX_XML, f"解压后超过 {MAX_XML // 1024 // 1024} MB，数据源可能有变化")  # 解压后太大（压缩炸弹）
    if not unzip.eof:  # 压缩内容不完整（读到一半断开）
        raise EOFError("压缩内容不完整")  # 当作网络问题，重试
    return xml  # 解压后的内容


def fetch(url, tries=3):  # 下载并按 UTF-8 解码；网络偶尔断开时等一会儿再试，最多 3 次
    check(url.startswith(f"https://{HOST}/"), f"只允许从 https://{HOST} 下载：{url}")  # 只连这一个网站
    # 用 Python 默认的标识如实访问，不伪装成浏览器；请求压缩传输（服务器支持时下载量小得多，从海外下载快很多）
    request = urllib.request.Request(url, headers={"Accept-Encoding": "gzip"})  # 请求
    for attempt in range(1, tries + 1):  # 第几次
        try:  # 尝试下载
            with OPENER.open(request, timeout=30) as resp:  # 每次读写最多等 30 秒
                return read_limited(resp).decode("utf-8")  # XML 是 UTF-8
        except (OSError, EOFError, zlib.error, http.client.HTTPException) as error:  # 连接被重置、超时、服务器出错、拒绝的跳转、读到一半断开、压缩内容坏了等网络问题
            if attempt == tries:  # 最后一次也失败
                raise TempFail(f"连不上 {url}（{error}）") from error  # 当作暂时的问题，交给调用方处理
            time.sleep(5 * attempt)  # 等 5 秒、10 秒再试
    raise TempFail(f"连不上 {url}")  # 不会走到这里（tries 至少为 1）


def valid_date(text):  # 是不是真实存在的日期（年-月-日）
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):  # 格式不对
        return False
    try:  # 尝试按日期解析（2 月 30 日这种会失败）
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError:  # 不是真实的日期
        return False
    return True


def parse(xml, game):  # 从开奖 XML 里取出每一期：期号、日期、红球、蓝球
    # 每期一行，例如 <row expect="26133" opencode="07,10,11,14,21,26|13" opentime="2026-11-19 21:15:00" .../>
    # 只用正则读属性，不解析 XML 实体，外部数据里有恶意构造的内容也不会出问题
    red_n, blue_n = game["red"][0], game["blue"][0]  # 红球、蓝球个数
    draws = []  # 结果
    for row in re.findall(r"<row\b([^>]*)/?>", xml):  # 每一期
        attr = dict(re.findall(r'(\w+)="([^"]*)"', row))  # 这一行的属性
        expect, code, opened = attr.get("expect", ""), attr.get("opencode", ""), attr.get("opentime", "")  # 期号、号码、开奖时间
        check(re.fullmatch(r"\d{5}", expect), f"{game['name']}期号格式不对：{expect[:20]!r}")  # 期号是 5 位数字，如 26133
        check(re.fullmatch(r"\d{1,2}(,\d{1,2})*\|\d{1,2}(,\d{1,2})*", code), f"{game['name']}第 {expect} 期号码格式不对：{code[:40]!r}")  # 红球|蓝球（每个号码一两位）
        check(valid_date(opened[:10]), f"{game['name']}第 {expect} 期开奖时间格式不对：{opened[:30]!r}")  # 以日期开头
        red, blue = ([int(n) for n in part.split(",")] for part in code.split("|"))  # 红球、蓝球
        check(len(red) == red_n and len(blue) == blue_n, f"{game['name']}第 {expect} 期号码个数不对：{code}")  # 个数要对
        draws.append({"issue": "20" + expect, "date": opened[:10], "red": sorted(red), "blue": sorted(blue)})  # 期号补上世纪前缀，如 26133 → 2026133；号码从小到大
    return draws  # 新的在前


def validate(draws, game):  # 校验：号码个数、范围、不重复、从小到大；期号唯一且递减；日期真实存在且随期号递增
    (red_n, red_max), (blue_n, blue_max) = game["red"], game["blue"]  # 规则
    check(len(draws) > 1000, f"{game['name']} 只有 {len(draws)} 期，数据源可能有变化")  # 期数太少说明解析出了问题
    check(draws[-1]["issue"] == game["first"], f"{game['name']} 第一期应为 {game['first']}，实际 {draws[-1]['issue']}")  # 历史要从第一期开始
    seen = set()  # 出现过的期号
    for i, d in enumerate(draws):  # 每一期
        for key, n, top in (("red", red_n, red_max), ("blue", blue_n, blue_max)):  # 红球、蓝球
            v = d[key]  # 号码
            check(len(v) == n and all(1 <= x <= top for x in v), f"{d['issue']} {key} 号码不合规则：{v}")  # 个数和范围
            check(v == sorted(set(v)), f"{d['issue']} {key} 号码重复或未排序：{v}")  # 不重复、从小到大
        check(valid_date(d["date"]), f"{d['issue']} 日期不对：{d['date']}")  # 日期真实存在
        check(d["issue"] not in seen, f"期号重复：{d['issue']}")  # 期号不重复
        seen.add(d["issue"])  # 记下
        if i:  # 与上一行（更新的一期）比较
            check(d["issue"] < draws[i - 1]["issue"] and d["date"] <= draws[i - 1]["date"], f"{d['issue']} 顺序不对")  # 期号递减、日期不增


def check_new(draws, old_rows, game):  # 新开奖的检查：开奖日、期号连续、日期先后、不在未来
    known = {r[0] for r in old_rows}  # 已有的期号
    today = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")  # 北京时间今天
    new = [d for d in draws if d["issue"] not in known]  # 新开的期
    for d in new:  # 每一期新开奖
        i = draws.index(d)  # 在全部数据里的位置（新的在前）
        check(i + 1 < len(draws), f"{game['name']}第 {d['issue']} 期前面没有上一期")  # 新开的期一定排在已有历史前面
        prev = draws[i + 1]  # 上一期
        check(d["date"] <= today, f"{game['name']}第 {d['issue']} 期日期 {d['date']} 在未来")  # 不能在未来
        check(d["date"] > prev["date"], f"{game['name']}第 {d['issue']} 期日期没有晚于上一期")  # 日期要往后
        weekday = datetime.strptime(d["date"], "%Y-%m-%d").weekday()  # 星期几（周一为 0）
        check(weekday in game["weekdays"], f"{game['name']}第 {d['issue']} 期开奖日 {d['date']} 不是开奖的星期")  # 必须是开奖日
        year, num = d["issue"][:4], int(d["issue"][4:])  # 年份和当年的序号
        if year == prev["issue"][:4]:  # 同一年
            check(num == int(prev["issue"][4:]) + 1, f"{game['name']}第 {d['issue']} 期期号不连续（上一期 {prev['issue']}）")  # 序号加一
        else:  # 跨年
            check(num == 1 and year == d["date"][:4], f"{game['name']}第 {d['issue']} 期跨年期号不对")  # 新一年从 001 开始
    return new  # 返回新开的期


def update(key, game):  # 更新一种彩票：抓取、校验、写入
    started = time.monotonic()  # 开始下载的时间
    draws = parse(fetch(game["url"]), game)  # 抓取并解析
    took = f"下载用了 {time.monotonic() - started:.0f} 秒"  # 下载用时（写进日志，方便查网络慢不慢）
    validate(draws, game)  # 校验，不通过就报错，不覆盖旧数据
    rows = [[d["issue"], d["date"], d["red"], d["blue"]] for d in draws]  # 紧凑格式：[期号, 日期, 红球, 蓝球]
    path = OUT / f"{key}.json"  # 输出文件
    old = json.loads(path.read_text("utf-8")) if path.exists() else None  # 旧数据
    if old:  # 已有旧数据时
        check(isinstance(old.get("draws"), list) and old["draws"], f"{game['name']}的旧数据文件有问题")  # 旧文件要有开奖历史
        check(rows[len(rows) - len(old["draws"]):] == old["draws"], f"{game['name']}的历史开奖和上次不一样（数据源改动了历史？）")  # 旧的期不能变
        check_new(draws, old["draws"], game)  # 检查新开的期
    if old and old["draws"] == rows:  # 没有新的开奖
        print(f"{game['name']}：没有新数据（最新 {rows[0][0]} 期，{took}）")  # 提示
        return  # 不改文件
    beijing = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")  # 北京时间
    data = {"game": key, "name": game["name"], "source": "500.com", "updated": beijing, "count": len(rows), "draws": rows}  # 新数据
    OUT.mkdir(exist_ok=True)  # 确保目录存在
    tmp = path.with_suffix(".tmp")  # 先写到临时文件
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", "utf-8")  # 紧凑写入
    tmp.replace(path)  # 再一次换上：写到一半被中断（例如超时）也不会留下半个文件
    print(f"{game['name']}：{len(rows)} 期，最新 {rows[0][0]} 期（{rows[0][1]}，{took}）")  # 提示


def stale_days(key):  # 本地数据最新一期离今天（北京时间）几天；没有数据或读不出来时当作很久
    today = datetime.now(timezone(timedelta(hours=8))).date()  # 今天
    try:  # 读最新一期的日期
        latest = json.loads((OUT / f"{key}.json").read_text("utf-8"))["draws"][0][1]  # 最新一期的日期
        return (today - datetime.strptime(latest, "%Y-%m-%d").date()).days  # 离今天几天
    except (OSError, ValueError, KeyError, IndexError, TypeError):  # 没有文件或文件有问题
        return 999  # 很久


def run():  # 两种彩票各自更新，返回退出码；一种出错不影响另一种，退出码取最严重的
    code = 0  # 成功
    for key, game in GAMES.items():  # 每种彩票
        try:  # 尝试
            update(key, game)  # 抓取、校验、写入
        except TempFail as error:  # 暂时连不上
            days = stale_days(key)  # 数据多久没更新了
            if days > STALE_DAYS:  # 太久了：不再当作暂时的问题
                print(f"{game['name']}更新失败：{error}；本地数据最新一期已经是 {days} 天前，连不上的时间太长了", file=sys.stderr)  # 打印原因
                code = 1  # 标记失败
            else:  # 等下一轮
                print(f"{game['name']}暂时连不上数据源，这一轮跳过，下一轮再试：{error}", file=sys.stderr)  # 打印原因
                code = code or 75  # 暂时失败（工作流里当作提醒，不算失败；已经有真正的失败时不覆盖）
        except Exception as error:  # 校验不通过等其他错误
            print(f"{game['name']}更新失败：{error}", file=sys.stderr)  # 打印原因
            code = 1  # 非零退出，GitHub Actions 会标记失败
    return code  # 返回退出码


if __name__ == "__main__":  # 直接运行时
    sys.exit(run())  # 用退出码告诉工作流结果
