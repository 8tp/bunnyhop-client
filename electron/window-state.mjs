export function sanitizeWindowBounds(raw) {
 if(!raw || typeof raw!=='object')return null;
 const {x,y,width,height}=raw;
 if(![x,y,width,height].every(Number.isFinite) || width<640 || height<480 || width>16000 || height>16000 || Math.abs(x)>100000 || Math.abs(y)>100000)return null;
 return {x:Math.round(x),y:Math.round(y),width:Math.round(width),height:Math.round(height)};
}
export function restoreWindowBounds(saved,displays,selected) {
 const b=sanitizeWindowBounds(saved);
 const area=(displays.find(d=>b && b.x<d.workArea.x+d.workArea.width && b.x+b.width>d.workArea.x && b.y<d.workArea.y+d.workArea.height && b.y+b.height>d.workArea.y) || selected)?.workArea || {x:0,y:0,width:1600,height:900};
 const width=Math.min(b?.width || 1600,area.width),height=Math.min(b?.height || 900,area.height);
 return {x:Math.max(area.x,Math.min(b?.x ?? area.x,area.x+area.width-width)),y:Math.max(area.y,Math.min(b?.y ?? area.y,area.y+area.height-height)),width,height};
}
/* Where the window is while it isn't fullscreen. A fullscreen or kiosk launch
   must open on the chosen display, so a position saved on another one doesn't
   count, and neither does one as big as the display: launches up to 0.2.6
   saved the fullscreen size as the window's own. Without this F11 turned
   fullscreen into a window with its title bar and edges off the screen. */
export function windowedBounds({windowMode,saved,displays,display}) {
 const b=sanitizeWindowBounds(saved);
 const full=display?.bounds;
 const covers=b && displays.some(d=>d.bounds && b.width>=d.bounds.width && b.height>=d.bounds.height);
 const elsewhere=b && windowMode!=='windowed' && full && !(b.x+b.width/2>=full.x && b.x+b.width/2<full.x+full.width && b.y+b.height/2>=full.y && b.y+b.height/2<full.y+full.height);
 if(b && !covers && !elsewhere)return restoreWindowBounds(b,displays,display);
 const area=display?.workArea || {x:0,y:0,width:1600,height:900};
 const width=Math.min(1600,Math.round(area.width*.85)),height=Math.min(900,Math.round(area.height*.85));
 return {x:area.x+Math.round((area.width-width)/2),y:area.y+Math.round((area.height-height)/2),width,height};
}
/* BrowserWindow.isKiosk() can't answer this: on Windows and Linux it is
   isFullScreen() under another name, so asking it kept F11 and the game's
   fullscreen switch from ever leaving fullscreen there. */
export function fullscreenSwitchAllowed(launch) {
 return launch?.windowMode!=='kiosk';
}

// Closing saves geometry, never replaces a pending launch preference. Without
// bounds (closed while fullscreen) the last saved ones stay.
export function settingsAfterWindowClose(settings,bounds) {
 return {...settings,windowBounds:sanitizeWindowBounds(bounds) ?? settings.windowBounds ?? null};
}
// An explicit fullscreen action may persist only when no launch override or
// newly selected mode is waiting for restart.
export function settingsAfterFullscreenAction(settings,{fullscreen,launchMode,cliMode=null}={}) {
 if(cliMode !== null || settings.windowMode !== launchMode)return settings;
 return {...settings,windowMode:fullscreen?'fullscreen':'windowed'};
}
