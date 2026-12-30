// Browser chrome follows the persisted review theme, not the OS. Own these
// two tags here rather than mutating Next-generated metadata during hydration.
export function themeInitScript(basePath: string) {
  const base = basePath.replace(/\/$/, "");
  const encoded = JSON.stringify(base).replace(/</g, "\\u003c");
  return `(function(){var p=location.pathname,b=${encoded};if(b){if(p===b)p="/";else if(p.indexOf(b+"/")===0)p=p.slice(b.length);else return;}if(p!=="/docs"&&p!=="/docs/"&&p!=="/"&&p!=="/studio"&&p.indexOf("/studio/")!==0&&p!=="/compare"&&p.indexOf("/compare/")!==0)return;var t="light";try{var r=localStorage.getItem("compair:prefs:v1");if(r&&JSON.parse(r).theme==="dark")t="dark";}catch(e){t="light";}var d=document.documentElement;d.dataset.studioTheme=t;d.style.backgroundColor=t==="dark"?"#050505":"#F4F3EE";d.style.colorScheme=t;
function meta(name){var element=document.createElement("meta");element.name=name;document.head.appendChild(element);return element;}
var color=meta("theme-color"),scheme=meta("color-scheme");
function chrome(){var dark=d.dataset.studioTheme==="dark";color.content=dark?"#050505":"#FAF9F5";scheme.content=dark?"dark":"light";}
chrome();new MutationObserver(chrome).observe(d,{attributes:true,attributeFilter:["data-studio-theme"]});})();`;
}
