// 主屏幕 App 的修正：底部不留白边、打开时内容不移动；打开时页面淡出来，脚本下载太慢时先显示页面的保险（在最下面）。放在页面最前面加载，第一帧就生效
  // iOS 26 主屏幕 App 的问题（WebKit Bug 301108）：页面本身比屏幕矮时，iOS 把可视区域缩短一个状态栏的高度，
  // 固定定位的背景也画到那条边为止，底部露出一条与状态栏等高的空白（灵动岛机型 59px）。
  // 页面原来是 height:100%，而 100% 在这种情况下正好少了状态栏的高度，所以页面“比屏幕矮”。
  // 解决：在 iOS 主屏幕 App 里让页面至少和屏幕一样高（--screen-h，用 JS 量屏幕高度，
  // 不用 env(safe-area-inset-top)：iOS 26.1 起它可能返回 0）。见 html.ios-app 样式
  (function fitScreen(){ // 立即执行：判断是否为主屏幕 App，并在尺寸变化时更新
    const root=document.documentElement // 根元素
    const ua=navigator.userAgent // 浏览器标识
    const isIOS=/iPad|iPhone|iPod/.test(ua)||(/Macintosh/.test(ua)&&navigator.maxTouchPoints>1) // 是否 iOS / iPadOS（iPadOS 伪装成 Mac，用触摸点数区分）
    const phone=/iPhone|iPod/.test(ua) // 是否 iPhone
    const probe=document.createElement("div") // 用来量 CSS 的 100lvh 实际有多高
    probe.style.cssText="position:fixed;top:0;left:0;width:0;height:100vh;height:100lvh;visibility:hidden;pointer-events:none" // 不可见、不占布局；不支持 lvh 时用 vh
    function update(){ // 更新
      if(!isIOS) return // 只处理 iOS
      const landscape=innerWidth>innerHeight // 是否横屏
      const longSide=Math.max(screen.width,screen.height),shortSide=Math.min(screen.width,screen.height) // 屏幕的长边、短边（iOS 的 screen 尺寸固定按竖屏给出）
      const screenH=landscape?shortSide:longSide // 当前方向下屏幕的高度
      const tall=longSide/shortSide>2 // 是否全面屏 iPhone（长边超过短边的两倍）
      root.appendChild(probe) // 放进页面才能量
      const view=Math.min(innerHeight,probe.offsetHeight||innerHeight) // 视口高度：CSS 和 JS 给的取较小者
      probe.remove() // 量完移除
      const lack=screenH-view // 屏幕比视口高出的部分
      const standalone=navigator.standalone===true||matchMedia("(display-mode: standalone)").matches||matchMedia("(display-mode: fullscreen)").matches // 系统给出的主屏幕 App 标记
      // 最多差多少算“正好差一个状态栏”（留一点余量）：系统说是主屏幕 App 时 80px；系统没说时按设备算：
      // iPad 的状态栏 24～32px；iPhone 横屏没有状态栏，竖屏时全面屏的 44～68px，带 Home 键的 20px。
      // 差得更多就不是状态栏：是浏览器自己的工具栏（iPhone 的 Safari 横屏约 50px，带 Home 键的 iPhone 在微信里 64px），或者 iPad 的分屏、窗口模式。
      // 这时页面不能撑到屏幕那么高：会比看得见的地方还高，内容往下移、底部切掉一截
      const bar=standalone?80:!phone?32:landscape?0:tall?80:24 // 最多差多少
      const gap=lack>0&&lack<=bar?lack:0 // 正好差一个状态栏：差多少；不是就是 0
      // 三种迹象任一出现就当作主屏幕 App：系统标记、显示模式、视口正好比屏幕矮一个状态栏。
      // 一旦认定就不再撤销：页面撑高后缺口会消失，撤销会让页面又变矮、来回跳
      if(standalone||gap) root.classList.add("ios-app") // 认定为主屏幕 App
      // iPhone 的主屏幕 App 和屏幕一样宽时，就是占满整个屏幕（没有分屏）：直接按屏幕高度排，不看量到的视口高度。
      // 刚打开时视口高度可能还没定下来，按它排的话内容会先偏上、再往下移
      const full=standalone&&phone&&innerWidth>=(landscape?longSide:shortSide) // 是否占满整个屏幕
      root.style.setProperty("--screen-h",`${lack>bar&&!full?view:screenH}px`) // 页面至少多高：当前方向的屏幕高度；视口比屏幕矮得多时只到视口的高度
      // 状态栏大约多高，只用来定顶部暗色渐变的长度（见 layout.css）。不用 env(safe-area-inset-top)：刚打开时它是 0，过一会儿才有值，渐变会突然变长
      root.style.setProperty("--status-h",`${!phone?24:landscape?0:tall?62:20}px`) // iPad 24px；iPhone 横屏没有状态栏，竖屏全面屏的按 62px，带 Home 键的 20px
      root.style.setProperty("--screen-extra",`${gap}px`) // 视口比屏幕矮的部分：固定背景层再往下多铺这么多（保险）
    }
    update() // 先算一次
    addEventListener("resize",update) // 旋转屏幕等尺寸变化时重新计算
  })() // 立即执行函数结束
// 打开时页面从底色里淡出来：layout.css 在最上面盖了一层底色（body::after），给根元素加上 page-ready，它就慢慢变透明。
// 要等头几帧顺畅地画出来再开始：刚打开时显卡要准备液体，头一两帧可能要等几百毫秒，马上开始的话，淡出的前半段就在等待里过去了，看起来还是一下子跳出来
  ;(function fadeIn(){ // 立即执行（开头的分号不能少：上一段以 })() 结尾，没有分号会被当成接着调用它）
    const root=document.documentElement // 根元素
    let first=0,last=0,smooth=0 // 第一帧和上一帧的时间；已经连续几帧顺畅
    function frame(now){ // 每一帧
      if(first) smooth=now-last<100?smooth+1:0 // 和上一帧隔不到 0.1 秒算顺畅
      else first=now // 记下第一帧的时间
      last=now // 留给下一帧比较
      if(smooth>1||now-first>1000) root.classList.add("page-ready") // 连续两次顺畅就开始淡出，最多等 1 秒
      else requestAnimationFrame(frame) // 还没好，等下一帧再看
    }
    const start=()=>requestAnimationFrame(frame) // 从下一帧开始看
    addEventListener("DOMContentLoaded",start) // 全部脚本运行完（下载失败的跳过）就开始
    // 保险：页面平时等全部脚本运行完才显示（index.html 里 main.js 的 blocking="render"），万一有脚本一直下载不到，最多等 4 秒就先显示，不会一直空白
    setTimeout(()=>{ // 4 秒后
      const script=document.querySelector("script[blocking]") // 让页面等着的那个脚本
      if(script) script.removeAttribute("blocking") // 不再等它（已经显示了的话没有影响）
      start() // 盖着的底色也淡出（已经淡出了的话没有影响）
    },4000)
  })() // 立即执行函数结束
