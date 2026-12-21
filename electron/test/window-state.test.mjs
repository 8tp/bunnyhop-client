import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeWindowBounds,restoreWindowBounds} from '../window-state.mjs';
test('window geometry rejects corrupt saved values and restores after a display is unplugged',()=>{
 assert.equal(sanitizeWindowBounds({x:NaN,y:0,width:800,height:600}),null);
 const d={workArea:{x:0,y:0,width:1920,height:1080}};
 assert.deepEqual(restoreWindowBounds({x:5000,y:100,width:1000,height:800},[d],d),{x:920,y:100,width:1000,height:800});
 assert.deepEqual(restoreWindowBounds({x:-100,y:-100,width:800,height:600},[d],d),{x:0,y:0,width:800,height:600});
});

test('pending mode survives close and fullscreen actions, while CLI mode remains one-off',async()=>{
 const {settingsAfterWindowClose,settingsAfterFullscreenAction}=await import('../window-state.mjs');
 const saved={windowMode:'windowed',profile:'compatibility'};
 const bounds={x:10,y:20,width:1000,height:700};
 assert.equal(settingsAfterWindowClose(saved,bounds).windowMode,'windowed');
 assert.equal(settingsAfterFullscreenAction(saved,{fullscreen:true,launchMode:'fullscreen'}),saved);
 const initial={windowMode:'fullscreen'};
 assert.equal(settingsAfterFullscreenAction(initial,{fullscreen:false,launchMode:'fullscreen',cliMode:'windowed'}),initial);
 assert.equal(settingsAfterWindowClose(initial,bounds).windowMode,'fullscreen');
 assert.equal(settingsAfterFullscreenAction(initial,{fullscreen:false,launchMode:'fullscreen'}).windowMode,'windowed');
});

const area=(x,y,width,height)=>({bounds:{x,y,width,height},workArea:{x,y,width,height:height-40}});
test('a fullscreen launch keeps a real window behind it, on the chosen display',async()=>{
 const {windowedBounds}=await import('../window-state.mjs');
 const left=area(0,0,1920,1080),right=area(1920,0,2560,1440),displays=[left,right];
 const at=(saved,display,windowMode='fullscreen')=>windowedBounds({windowMode,saved,displays,display});
 assert.deepEqual(at(null,left),{x:160,y:78,width:1600,height:884});
 // 0.2.6 saved the fullscreen size as the window's: it is not one.
 assert.deepEqual(at({x:0,y:0,width:1920,height:1080},left),at(null,left));
 assert.deepEqual(at({x:0,y:0,width:1920,height:1080},left,'windowed'),at(null,left));
 const mine={x:300,y:200,width:1200,height:700};
 assert.deepEqual(at(mine,left),mine);
 // Fullscreen goes to the chosen display even if the window was last on the other one.
 assert.deepEqual(at(mine,right),{x:2400,y:250,width:1600,height:900});
 assert.deepEqual(at(mine,right,'windowed'),mine);
 const small=area(0,0,1280,720);
 assert.deepEqual(windowedBounds({windowMode:'fullscreen',saved:null,displays:[small],display:small}),{x:96,y:51,width:1088,height:578});
});
test('closing while fullscreen keeps the last window position, and only a kiosk launch blocks the switch',async()=>{
 const {settingsAfterWindowClose,fullscreenSwitchAllowed}=await import('../window-state.mjs');
 const windowBounds={x:10,y:20,width:1000,height:700};
 assert.deepEqual(settingsAfterWindowClose({windowBounds},null).windowBounds,windowBounds);
 assert.equal(settingsAfterWindowClose({},null).windowBounds,null);
 assert.deepEqual(['fullscreen','windowed','kiosk'].map(windowMode=>fullscreenSwitchAllowed({windowMode})),[true,true,false]);
});
