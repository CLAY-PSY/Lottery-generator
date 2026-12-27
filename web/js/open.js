// 打开页面：layout.css 在最上面盖了一层底色（body::after），最先画出来的就是它。盖着的时候等两件事，都好了，整个页面才从底色里慢慢淡出来（给根元素加上 page-ready）：
//   1. 有没有新版：页面、样式、脚本都存在手机里，打开时直接用；同时问服务器有没有新版，有就等它下载好、删掉旧版（见 sw.js），换上新版再显示
//   2. 液体背景画好了没有（liquid-glass.js 给根元素加上 lg-settled），画面顺不顺：显卡刚开始画时可能卡住几百毫秒，马上淡出的话，前半段就在等待里过去了，看起来还是一下子跳出来
// 网络慢，几秒内问不到、下载不完时，先显示手机里存好的；新版一下载好，页面自己淡回底色、换上新版再淡出来，选好的彩种、方式和已经选出的号码都留着
// 放在页面最前面加载；万一它自己没下载到，layout.css 里有保险：5 秒后底色自己变透明
;(function openPage(){ // 立即执行
  const CHECK_MS=3000 // 问有没有新版：最多等 3 秒（网络卡住时不能一直空着）
  const RENEW_MS=8000 // 有新版：最多等到打开后 8 秒，还没下载好就先显示现在的
  const DRAW_MS=1500 // 液体背景：最多等 1.5 秒
  const RETRY=[5,15,30,60,120] // 没问到、没下载完：过这么多秒再试（用完后等下次回到前台）
  const root=document.documentElement // 根元素
  const sw=(()=>{try{return location.protocol.startsWith("http")&&navigator.serviceWorker||null}catch(error){return null}})() // 离线缓存；浏览器不支持、不让用，或者直接打开本地文件时没有
  const renewedAt=()=>{try{return +sessionStorage.getItem("renewed")}catch(error){return Infinity}} // 上次换新版的时间（浏览器不让存东西时当作永远刚换过：不自动换，免得来回刷新）
  const cached=!!(sw&&sw.controller) // 页面是不是从手机里打开的；第一次打开时直接从网上取，本来就是最新的
  let holding=cached&&Date.now()-renewedAt()>10000 // 要不要等新版的消息：刚换上新版的不用再等
  let shown=false // 页面已经淡出来了
  let leaving=false // 正在换上新版

  // 一、淡出
  let last=0,smooth=0,waited=0 // 上一帧的时间；连续几帧顺畅；一共等了多久
  function frame(now){ // 每一帧
    const gap=last?now-last:0 // 和上一帧隔多久
    if(last) smooth=gap<100?smooth+1:0 // 不到 0.1 秒算顺畅
    waited+=Math.min(gap,100) // 卡住的时间不全算：卡完之后还要看几帧顺不顺
    last=now // 留给下一帧比较
    const drawn=smooth>1&&root.classList.contains("lg-settled")||waited>DRAW_MS // 液体背景画好了、连续两次顺畅，或者等得太久了
    if(!drawn||holding||leaving) requestAnimationFrame(frame) // 还没好，下一帧再看
    else show() // 都好了
  }
  function start(){ // 开始看（只开始一次）
    if(!start.done) requestAnimationFrame(frame) // 从下一帧开始
    start.done=true // 记下
  }
  function show(){ // 整个页面淡出来
    shown=true // 记下
    root.classList.add("page-ready") // 底色变透明（见 layout.css）
    if(cached) setTimeout(recheck,3000) // 3 秒后，请离线缓存在后台再核对一遍
  }
  addEventListener("DOMContentLoaded",start) // 全部脚本运行完（下载失败的跳过）就开始
  setTimeout(start,4000) // 有脚本一直下载不到时，最多等 4 秒
  root.classList.add("page-open") // 底色什么时候变透明由这里决定，layout.css 里的保险不用了
  if(!sw) return // 没有离线缓存：每次都直接从网上取，不用管新版

  // 二、换上新版
  let coming=false // 有新版，正在下载
  let checkedAt=0 // 上次问服务器的时间
  let tries=0 // 连着几次没问到了
  let timer=0 // 下次再试的计时器
  let tappedAt=-1e9 // 上次点屏幕的时间
  let answered=false // 离线缓存回答过没有（v28 及以前的不会回答）
  let slow=false // 打开时等了 5 秒以上
  function check(){ // 问有没有新版：由离线缓存去问服务器，有就下载好、换掉旧的（见 sw.js 的 check），回答在下面的 message 里
    clearTimeout(timer) // 不用再等下次
    checkedAt=Date.now() // 记下时间
    if(sw.controller) sw.controller.postMessage("check") // 问（第一次打开时还没有离线缓存，不用问）
    sw.register("sw.js").then(reg=>{if(sw.controller) return reg.update()}).catch(()=>{}) // 离线缓存程序本身由浏览器更新：第一次打开时安装，以后每次都让浏览器看看有没有新的（不等它：Chrome 刚启动时要过几秒才去看）
  }
  function recheck(){ // 请离线缓存把存着的文件和服务器上的逐个对一遍（见 sw.js）
    if(sw.controller&&!coming) sw.controller.postMessage("recheck") // 正在下载新版时不用
  }
  function release(){coming=holding=false} // 不用再等了，可以显示
  function failed(){ // 没问到、没下载完：先显示现在的，过一会儿再问
    release() // 不等了
    clearTimeout(timer) // 只留一个计时器
    if(tries<RETRY.length) timer=setTimeout(check,RETRY[tries++]*1000) // 再问
  }
  function busy(){ // 现在换会打断用的人：正在生成号码、开着“保存图片”的预览、刚点过屏幕，或者页面在后台（回来以后再换，能看到它慢慢变，不是突然变）
    try{if(isRolling) return true}catch(error){} // isRolling 在 common.js 里；它没有加载好时当作没在生成
    return document.visibilityState!=="visible"||!!document.querySelector(".ios-save-overlay")||performance.now()-tappedAt<2000 // 其他几种
  }
  function renew(){ // 手机里已经换成新版，旧版没有了：重新打开页面
    if(leaving) return // 已经在换了
    const wait=renewedAt()+60000-Date.now() // 保险：一分钟最多换一次，不会来回刷新
    if(wait>0){ // 刚换过
      release() // 先显示
      if(wait<=60000) setTimeout(renew,wait) // 满一分钟再换
      return // 结束
    }
    if(shown&&busy()){setTimeout(renew,1000);return} // 不打断，过 1 秒再看
    try{sessionStorage.setItem("renewed",Date.now())}catch(error){release();return} // 记下时间；浏览器不让存就不换（号码也记不下来，会弄丢），下次打开就是新版
    try{if(shown) keepState()}catch(error){} // 记下选好的彩种、方式和号码（见 main.js）；页面没有加载好时没有可记的
    leaving=true // 正在换
    root.classList.add("page-leaving") // 淡回底色（见 layout.css）
    setTimeout(()=>location.reload(),shown?350:0) // 重新打开；还盖着底色时马上打开，看不出来
  }
  sw.addEventListener("message",({data})=>{ // 离线缓存发来的回答
    answered=true // 回答过
    if(data==="latest"){tries=0;release()} // 已经是最新
    if(data==="outdated") coming=true // 有新版，正在下载
    if(data==="failed") failed() // 没问到，或者没下载完
    if(data==="new-version") renew() // 换好了
  })
  if(sw.startMessages) sw.startMessages() // 马上开始收消息（默认要等整个页面读完）
  addEventListener("DOMContentLoaded",()=>{slow=performance.now()>5000}) // 页面读完时记下
  sw.addEventListener("controllerchange",()=>{ // 换了新的离线缓存
    if(cached&&slow&&!answered) renew() // 打开时用的是 v28 及以前的：它等一个文件超过 5 秒就先用旧的，这次可能新旧混着，换成新的
    else if(holding) check() // 还在等回答：问新的
  })
  addEventListener("pointerdown",()=>{tappedAt=performance.now()},true) // 记下点屏幕的时间
  if(cached) check() // 页面是从手机里打开的：马上问
  else addEventListener("load",check) // 第一次打开：页面加载完再安装离线缓存，不和页面抢网络
  setTimeout(()=>{if(!coming) holding=false},CHECK_MS) // 一直没有回答：先显示
  setTimeout(()=>{holding=false},RENEW_MS) // 新版下载得太慢：先显示
  addEventListener("online",()=>{tries=0;check()}) // 重新连上网时再问
  document.addEventListener("visibilitychange",()=>{ // 从后台回来时再问：手机上的 App 常常一直开着，不会重新打开页面
    if(document.visibilityState!=="visible"||Date.now()-checkedAt<30000) return // 切到后台时不管；半分钟内问过的不用再问
    tries=0 // 重新计数
    check() // 问一次
  })
})() // 立即执行函数结束
