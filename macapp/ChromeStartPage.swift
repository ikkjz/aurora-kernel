import WebKit

/// 仅 macOS 起始页的 Chrome 风格皮肤：保留共享页面的搜索、快捷方式和设置事件，不修改跨平台 CSS。
enum ChromeStartPage {
    static let script = #"""
    (function () {
      if (location.protocol !== 'aurora:' || location.hostname !== 'start') return;
      function install() {
        if (document.getElementById('aurora-mac-chrome-start')) return;
        var style = document.createElement('style');
        style.id = 'aurora-mac-chrome-start';
        style.textContent = `
          html,body,#app,.workspace,.stage{background:#fff}
          .home{display:flex;justify-content:center;align-items:flex-start;padding:0 24px;background:#fff;overflow:auto}
          .home-inner{width:min(740px,100%);max-width:740px;margin:0;padding:clamp(70px,17vh,154px) 0 48px}
          .brand-logo{display:none}
          .greeting{font-size:0;line-height:1;margin:0 0 34px;text-align:center;letter-spacing:normal}
          .greeting::after{content:'Aurora';display:block;color:#365bb3;font:600 86px/1.1 -apple-system,BlinkMacSystemFont,'Helvetica Neue',sans-serif;letter-spacing:-4px}
          .home-search{position:relative;width:min(560px,100%);height:50px;border-radius:26px;padding:0 22px 0 52px;border:1px solid transparent;background:#fff;box-shadow:0 1px 6px rgba(32,33,36,.24);gap:0}
          .home-search::before{content:'';position:absolute;left:20px;top:16px;width:18px;height:18px;background:center/18px no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%235f6368' stroke-width='2'%3E%3Ccircle cx='10.5' cy='10.5' r='6.5'/%3E%3Cpath d='m16 16 4.5 4.5'/%3E%3C/svg%3E")}
          .home-search:focus-within{border-color:#8ab4f8;box-shadow:0 1px 6px rgba(32,33,36,.24)}
          .home-search input{height:46px;line-height:46px;font-size:16px;color:#202124}
          .home-search input::placeholder{color:#757575}
          .dash{display:block;margin-top:26px;padding:0;border:0;border-radius:0;background:none;min-height:0}
          .dash>.col-mid,.dash>.services,.dash>.note{display:none}
          .card.fav{display:block;border:0;padding:0;background:none}
          .card.fav>h2{display:none}
          .shortcut-grid{display:flex;justify-content:center;flex-wrap:wrap;gap:8px 0;max-width:672px;margin:0 auto;background:none;border-radius:0;overflow:visible}
          .shortcut-item{position:relative;flex:none;width:112px;height:108px;border:0;border-radius:10px;background:none}
          .shortcut-item:hover{background:#f1f3f4}
          .shortcut-link{height:108px;min-height:0;padding:12px 8px;gap:12px;justify-content:flex-start;font-size:12px;color:#3c4043}
          .shortcut-link .favicon,.shortcut-link .avatar{box-sizing:border-box;width:44px;height:44px;padding:10px;border-radius:50%;background:#f1f3f4!important;object-fit:contain;color:#3c4043;font-size:18px}
          .shortcut-link .avatar{display:flex;align-items:center;justify-content:center}
          .shortcut-link .lbl{max-width:96px;line-height:18px}
          .shortcut-item .remove-item{position:absolute;right:2px;top:2px;padding:0;width:20px;height:20px;border-radius:50%;color:#5f6368}
          .shortcut-item .remove-item:hover{background:#dadce0}
          .shortcut-add{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:12px;flex:none;width:112px;height:108px;min-height:0;padding:12px 8px;border:0;border-radius:10px;background:none;font-size:0;color:#3c4043}
          .shortcut-add::before{content:'+';display:flex;align-items:center;justify-content:center;width:44px;height:44px;flex:none;border-radius:50%;background:#e8f0fe;color:#1967d2;font:26px/1 -apple-system,sans-serif}
          .shortcut-add::after{content:'添加快捷方式';font:12px/18px -apple-system,sans-serif}
          .shortcut-add:hover{background:#f1f3f4;color:#3c4043}
          .home-settings{position:fixed;right:20px;bottom:18px;width:auto;height:34px;padding:0 16px;border:1px solid #dadce0;border-radius:18px;box-shadow:0 1px 2px rgba(60,64,67,.12);background:#e8f0fe;color:#1967d2;font:12px -apple-system,sans-serif}
          .home-settings svg{display:none}
          .home-settings::after{content:'自定义 Aurora'}
          @media(max-height:650px){.home-inner{padding-top:54px}.greeting{margin-bottom:26px}.greeting::after{font-size:72px}}
          @media(prefers-color-scheme:dark){
            html,body,#app,.workspace,.stage,.home{background:#202124}
            .greeting::after{color:#d2e3fc}
            .home-search{background:#303134;box-shadow:0 1px 6px #171717}
            .home-search input,.shortcut-link,.shortcut-add{color:#e8eaed}
            .home-search input::placeholder{color:#bdc1c6}
            .shortcut-item:hover,.shortcut-add:hover{background:#303134}
            .shortcut-link .favicon,.shortcut-link .avatar{background:#303134!important;color:#e8eaed}
            .shortcut-add::before{background:#303134;color:#8ab4f8}
            .home-settings{background:#303134;color:#8ab4f8;border-color:#5f6368}
          }
        `;
        document.head.appendChild(style);
        var greeting = document.getElementById('greeting');
        if (greeting) { greeting.setAttribute('aria-label','Aurora'); greeting.setAttribute('role','heading'); }
        var search = document.getElementById('home-query');
        if (search) { search.placeholder = '搜索网页'; search.setAttribute('aria-label','搜索网页'); }
        var settings = document.getElementById('btn-home-settings');
        if (settings) settings.setAttribute('aria-label','自定义 Aurora 首页');
        var add = document.querySelector('.shortcut-add');
        if (add) add.setAttribute('aria-label','添加快捷方式');
        var appearance = window.matchMedia('(prefers-color-scheme:dark)');
        function theme() { if (window.AuroraSetTheme) AuroraSetTheme(appearance.matches ? 'dark' : 'light'); }
        theme();
        if (appearance.addEventListener) appearance.addEventListener('change', theme);
      }
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, {once:true});
      else install();
    })();
    """#
}
