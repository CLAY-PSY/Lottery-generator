// 公共部分：页面元素、彩种和选号方式、分段控件动画、触摸发光、加密随机数、号码球、过程窗口、逐字打出、按钮状态
// 安全：页面上所有文字都用 textContent 写入，不拼 HTML（不用 innerHTML），数据文件里即使混进了 HTML 也只会当作普通文字
const resultInner=document.getElementById("result-inner") // 结果内容元素
const typeInputs=document.querySelectorAll('input[name="type"]') // 两个彩种单选框
let isRolling=false // 是否正在生成号码
function getType(){ // 取当前选中的彩种
  return document.querySelector('input[name="type"]:checked').value // 返回选中单选框的值：ssq 或 dlt
}
const modeInputs=document.querySelectorAll('input[name="mode"]') // 两个选号方式单选框
function getMode(){ // 取当前选中的选号方式
  return document.querySelector('input[name="mode"]:checked').value // 返回 random（随机选号）或 deep（深度思考）
}
// 两个分段控件（彩种、选号方式）共用：切换时滑块播放液态拉伸动画
document.querySelectorAll(".segmented").forEach(ctl=>{ // 每个分段控件
  const thumb=ctl.querySelector(".segmented-thumb") // 它的滑块
  ctl.querySelectorAll("input").forEach(input=>input.addEventListener("change",()=>{ // 每个单选框切换时
    thumb.classList.remove("morph") // 先去掉拉伸动画的类
    void thumb.offsetWidth // 读取一次布局，强制浏览器应用上一步，才能重新播放动画
    thumb.classList.add("morph") // 加回类，播放液态拉伸动画
    if(!isRolling){ // 不在生成中时（换了彩种或选号方式，旧号码不再对应）
      resultInner.textContent="" // 清空结果
      resultInner.className="result-inner" // 去掉深度思考的样式
      showPickGhosts(false) // 一注卡片放回空球（个数按当前彩种）
    }
  }))
  thumb.addEventListener("animationend",()=>thumb.classList.remove("morph")) // 拉伸动画播完后去掉类
})
;(function liquidGlassTouchLight(){ // 立即执行：触摸发光
  let lit=[] // 当前亮着的元素
  function place(el,e){ // 把光晕移到手指位置
    const r=el.getBoundingClientRect() // 元素在屏幕上的位置
    el.style.setProperty("--lx",`${e.clientX-r.left}px`) // 手指相对元素左边的距离
    el.style.setProperty("--ly",`${e.clientY-r.top}px`) // 手指相对元素上边的距离
  }
  function release(){ // 熄灭所有光晕
    lit.forEach(el=>el.classList.remove("lit")) // 去掉 lit 类
    lit=[] // 清空列表
  }
  document.addEventListener("pointerdown",e=>{ // 按下时
    release() // 先熄灭上一次的
    const ctl=e.target.closest("button,.segmented") // 找到按下的按钮或分段控件
    if(!ctl) return // 不是控件就不处理
    const isSeg=ctl.matches(".segmented") // 是不是分段控件
    if(isSeg&&ctl.querySelector("input").disabled) return // 分段控件禁用时不发光
    if(ctl.disabled) return // 按钮禁用时不发光
    const surface=isSeg?ctl.querySelector(".segmented-thumb"):ctl // 分段控件让自己的滑块发光，按钮让自己发光
    lit=[surface] // 记入列表
    const panel=ctl.closest(".glass") // 所在的玻璃面板
    if(panel) lit.push(panel) // 面板也一起带亮
    lit.forEach(el=>{ // 每个要亮的元素
      place(el,e) // 光晕移到手指位置
      el.classList.add("lit") // 亮起
    })
  })
  document.addEventListener("pointermove",e=>{ // 手指移动时
    lit.forEach(el=>place(el,e)) // 光晕跟着手指走
  })
  document.addEventListener("pointerup",release) // 松手时熄灭
  document.addEventListener("pointercancel",release) // 触摸被系统打断时熄灭
})() // 立即执行函数结束
// 加密随机数（随机选号用）
const randomWord=new Uint32Array(1) // 存放一个 32 位随机数的缓冲区，重复使用
function randomIndex(max){ // 取 [0,max) 的无偏随机整数，按“落点”算：把 0～2^32 的随机数平均分成 max 段，随机数落在第几段就是第几个
  const size=Math.floor(0x100000000/max),limit=size*max // 每段一样宽（size 个数）；limit 以上是分不匀的尾部，落在那里要重取
  for(;;){ // 直到取到可用的数
    crypto.getRandomValues(randomWord) // 浏览器的加密随机数生成器
    const x=randomWord[0] // 0～4294967295 之间的整数
    if(x<limit) return Math.floor(x/size) // 可用：落在第几段（从 0 数）
  } // 落在尾部的作废，重取
}
function pad2(n){ // 号码补零成两位
  return String(n).padStart(2,"0") // 例如 7 → 07
}
function createBall(n,color){ // 创建一个号码球
  const span=document.createElement("span") // 外层：球
  span.className=`ball ${color}` // 球的样式：ball 加颜色（red 或 blue）
  const num=document.createElement("span") // 内层：数字
  num.className="ball-num" // 数字的样式（按字形居中）
  num.textContent=pad2(n) // 补零成两位数
  span.appendChild(num) // 数字放进球里
  return span // 返回这个球
}
function processWindow(){ // 新建过程窗口（深度思考、随机选号共用）：清空结果区，放上标题行和正文，返回标题和正文（标题先空着，由调用的地方逐字打出）
  resultInner.textContent="" // 清空结果区
  resultInner.className="result-inner deep" // 过程窗口的样式
  resultInner.scrollTop=0 // 滚回顶部
  const head=document.createElement("div") // 标题行
  head.className="deep-head" // 样式
  const dot=document.createElement("span") // 圆点（进行中闪动）
  dot.className="deep-dot" // 样式
  const title=document.createElement("span") // 标题，例如“深度思考中”（标题行高度固定，空着时不会跳动）
  title.className="deep-title" // 样式
  head.append(dot,title) // 圆点和标题
  const log=document.createElement("div") // 过程正文
  log.className="deep-log" // 样式
  resultInner.append(head,log) // 放进结果区
  return {title,log} // 标题（完成后改字）、正文
}
function addLine(log){ // 过程窗口里新起一行：加粗的小标题 + 正文，返回这两段（都还空着，由调用的地方写字）
  const p=document.createElement("p") // 一行
  p.className="deep-p" // 样式
  const label=document.createElement("b") // 小标题，例如“第一步｜获取数据”
  label.className="deep-step" // 样式
  const body=document.createElement("span") // 正文
  p.append(label,body) // 放进这一行
  log.appendChild(p) // 放进窗口
  return [label,body] // 小标题、正文
}
let refitSteps=null // 当前过程窗口重新调字号的函数：转屏、窗口变宽变窄后要重新调，不然原来的字号放不下，行尾会被切掉
let refollow=null // 当前过程窗口重新对齐的函数：转屏后窗口的高矮变了，原来滚到的位置、上下的渐隐都不对了
addEventListener("resize",()=>{ // 窗口尺寸变化时（包括转屏）
  if(refitSteps) refitSteps() // 重新调字号
  if(refollow) refollow() // 再重新对齐：本来停在最新一行的，还停在最新一行；重新算上下渐隐
})
function fitSteps(log,lines){ // 过程分五步写（深度思考、随机选号都是）：一步一行，行高固定，五行正好占满结果框（见 process.css）；量出最长的一行，放不下就按比例把字调小，每行都不换行
  const fit=()=>{ // 按现在的宽度调字号
    if(!log.isConnected){refitSteps=null;return} // 这个窗口已经被换掉了
    log.style.fontSize="" // 先恢复样式表里的字号（12.5px）再量
    const probe=document.createElement("p") // 量宽度用的一行
    probe.className="deep-p" // 和正文一样的样式
    probe.style.cssText="position:absolute;visibility:hidden;white-space:nowrap" // 不显示、不换行
    log.appendChild(probe) // 放进去才量得出来
    const room=log.clientWidth-parseFloat(getComputedStyle(log).paddingLeft)-2 // 一行能放多宽（留 2px 余量）
    let need=0 // 最长的一行要多宽
    for(const [label,text] of lines){ // 每一行：加粗的小标题 + 话
      const b=document.createElement("b") // 小标题
      b.className="deep-step" // 样式
      b.textContent=label // 例如“第一步｜获取数据”
      probe.textContent="" // 清空
      probe.append(b,text) // 换成这一行
      need=Math.max(need,probe.getBoundingClientRect().width) // 记下最宽的
    }
    probe.remove() // 量完拿掉
    if(need>room) log.style.fontSize=`${Math.max(8,12.5*room/need).toFixed(2)}px` // 放不下：按比例把字调小（最小 8px）
  }
  fit() // 先调一次
  refitSteps=fit // 窗口尺寸变化时再调
}
function typeOut(parts,ms,follow,start=performance.now()){ // 逐字打出（标题、小标题、每句话、提示都用它）：parts 是 [[元素, 字], …]，按顺序一个字一个字写进各自的元素，从 start 时刻起一共用 ms 毫秒；
  // ms 不大于 0 时（减弱动态效果）一下子写完。返回 {done, finish}：done 在全部写完时兑现；finish() 立刻写完（设备慢、下一句该开始了还没写完时用）
  const total=parts.reduce((sum,[,text])=>sum+text.length,0) // 一共几个字
  let shown=-1,resolve // 已经显示了几个字（-1：还没开始）；写完时调用
  const done=new Promise(r=>resolve=r) // 全部写完
  const show=n=>{ // 显示前 n 个字
    if(n===shown) return // 和上次一样，不用重写
    shown=n // 记下
    let left=n // 还能显示几个字
    for(const [el,text] of parts){ // 每个元素显示轮到它的那几个字（前一段写完才轮到下一段）
      const part=text.slice(0,Math.min(text.length,left)) // 这个元素该显示的字
      if(el.textContent!==part) el.textContent=part // 有变化才写（写完的小标题不再重写）
      left=Math.max(0,left-text.length) // 剩下的字留给后面的元素
    }
    if(follow) follow() // 滚到最新一行
    if(n===total) resolve() // 写完了
  }
  const finish=()=>show(total) // 立刻写完
  if(!(ms>0)||!total){finish();return {done,finish}} // 不用动画或没有字：一下子写完
  show(0) // 先清空
  const tick=now=>{ // 每一帧
    if(shown===total) return // 已经写完（被 finish 补全了）
    show(Math.min(total,Math.max(0,Math.ceil(total*(now-start)/ms)))) // 按时间该显示到第几个字（掉帧时直接跳到该到的位置）
    if(shown<total) requestAnimationFrame(tick) // 没写完继续
  }
  requestAnimationFrame(tick) // 开始
  return {done,finish} // 写完的 Promise、立刻写完的函数
}
function showMessage(text,ms){ // 结果区只显示一句提示（出错时用），逐字打出：一共用 ms 毫秒（0 时一下子写完）；返回写完的 Promise
  resultInner.textContent="" // 清空
  resultInner.className="result-inner" // 普通样式
  const p=document.createElement("div") // 提示
  p.className="deep-p" // 样式
  p.style.alignSelf="stretch" // 占满宽度
  resultInner.appendChild(p) // 放进结果区
  return typeOut([[p,text]],ms).done // 逐字打出提示
}
function logScroller(log){ // 过程窗口的滚动：新内容出来时自动滚到最新一行；手指往上翻看时不再自动滚动（不会被拽回），滑回底部后继续跟随；上下还有内容时边缘渐隐
  let stick=true,auto=-1 // 是否跟随最新内容、程序自己滚到的位置
  const fade=()=>{ // 上面还有内容就让顶部渐隐，下面还有内容就让底部渐隐
    log.classList.toggle("fade-top",log.scrollTop>1) // 往下滚过
    log.classList.toggle("fade-bottom",log.scrollTop+log.clientHeight<log.scrollHeight-1) // 还没滚到底
  }
  log.addEventListener("scroll",()=>{ // 滚动时
    const bottom=log.scrollHeight-log.scrollTop-log.clientHeight<24 // 离底部不到 24px：算在底部
    if(bottom||Math.abs(log.scrollTop-auto)>1) stick=bottom // 在底部就（继续）跟随；手指滑到了别处（不是程序滚到的位置）就停住
    fade() // 更新渐隐
  },{passive:true})
  const follow=()=>{ // 有新内容时调用：跟随时滚到最新一行，并更新渐隐
    if(stick){log.scrollTop=log.scrollHeight;auto=log.scrollTop} // 记下程序滚到的位置，滚动事件里据此区分是不是手指滑的
    fade() // 更新渐隐
  }
  refollow=()=>{if(log.isConnected) follow();else refollow=null} // 窗口尺寸变化时用（这个窗口已经被换掉时不用管了）
  return {follow} // 有新内容时调用的函数
}
let focusBack=null // 禁用前获得焦点的按钮或选项
function toggleButtons(disabled){ // 统一禁用或启用按钮、彩种切换和选号方式切换
  if(disabled) focusBack=document.activeElement // 先记下焦点在哪：按钮禁用后 Chrome 等浏览器会丢掉焦点，用键盘、读屏软件的人要从头再找一遍
  document.getElementById("generate-btn").disabled=disabled // “生成号码”按钮
  document.getElementById("save-btn").disabled=disabled // “保存图片”按钮
  typeInputs.forEach(input=>input.disabled=disabled) // 两个彩种单选框
  modeInputs.forEach(input=>input.disabled=disabled) // 两个选号方式单选框
  if(!disabled&&focusBack&&focusBack!==document.body&&document.activeElement===document.body) focusBack.focus({preventScroll:true}) // 恢复后焦点丢了就还回去（焦点还在、或者已经移到别处时不动）
}
