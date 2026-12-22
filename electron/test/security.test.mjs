import test from 'node:test';
import assert from 'node:assert/strict';
import {deepLinkFrom,deepLinkTarget,downloadDecision,sanitizeRunSummary,isArchivableRun,settingsAssetName} from '../security.mjs';
import {isGameUrl,isAllowedNavigation,isMenuUrl, isSignInUrl,newWindowTarget,childLink,signInKey,buildFlags} from '../policy.mjs';
import {sanitizeSettings,applyPreset} from '../settings.mjs';
test('trusted navigation rejects spoofed hosts, credentials and local files',()=>{
 for(const u of ['https://bunnyhop.lol.evil.test','http://bunnyhop.lol/','file:///etc/passwd','https://user@bunnyhop.lol/']) assert.equal(isGameUrl(u),false);
 assert.equal(isAllowedNavigation('https://discord.com/oauth2/authorize'),true);
 assert.equal(isAllowedNavigation('https://example.com'),false);
});
test('deep links map only game routes and never escape origin',()=>{
 assert.equal(deepLinkTarget('bunnyhop://map/bhop_arcane'),'https://bunnyhop.lol/?map=bhop_arcane');
 assert.equal(deepLinkTarget('bunnyhop://replay/abc123'),'https://bunnyhop.lol/replay/abc123');
 for(const u of ['bunnyhop://map/../evil','bunnyhop://open?url=https://evil.test','bunnyhop://replay/%2fetc','bunnyhop://user@map/foo']) assert.equal(deepLinkTarget(u),null);
});
test('a launch takes its link from the arguments, wherever it is',()=>{
 assert.equal(deepLinkFrom(['--allow-file-access','C:\\Bunnyhop.exe','bunnyhop://map/bhop_arcane']),'https://bunnyhop.lol/?map=bhop_arcane');
 for(const argv of [[],['--settings'],['bunnyhop://open?url=https://evil.test'],undefined]) assert.equal(deepLinkFrom(argv),null);
});
test('replay downloads have a user-selected destination and executable downloads refused',()=>{
 assert.equal(downloadDecision({pageUrl:'https://bunnyhop.lol',downloadUrl:'blob:https://bunnyhop.lol/id',filename:'run.bhr'}).filename,'run.bhr');
 assert.equal(downloadDecision({pageUrl:'https://evil.test',downloadUrl:'data:text/plain,x',filename:'run.bhr'}),null);
 assert.equal(downloadDecision({pageUrl:'https://bunnyhop.lol',downloadUrl:'https://bunnyhop.lol/run.exe',filename:'run.exe'}),null);
});
test('summaries are bounded data and do not grant score authority',()=>{
 const s=sanitizeRunSummary({mapId:'x'.repeat(200),mapName:'Test',timeMs:1000,ticks:128,tickRate:128,verified:'true',mode:'invalid',secret:'x'});
 assert.equal(s.mapId.length,80);assert.equal(s.verified,false);assert.equal(s.mode,'solo');assert.equal('secret' in s,false);
 assert.equal(isArchivableRun(s),true);assert.equal(isArchivableRun({...s,timeMs:null}),false);
 assert.equal(sanitizeRunSummary({timeMs:Infinity,ticks:-1}).timeMs,null);
});
test('settings assets have an exact allowlist and balanced defaults avoid rendering flags',()=>{
 assert.equal(settingsAssetName('bunnyhop-settings://app/../../secret'),null);
 assert.equal(settingsAssetName('bunnyhop-settings://app/index.html'),'index.html');
 assert.deepEqual(buildFlags(sanitizeSettings()),['--force_high_performance_gpu']);
 assert.equal(sanitizeSettings().discordApplicationId,'1556467060916224040');
 for(const profile of ['competitive','balanced','compatibility']) assert.equal(buildFlags(applyPreset({},profile)).includes('--disable-frame-rate-limit'),false);
 assert.equal('sidecarMode' in sanitizeSettings({sidecarMode:'complete'}),false);
});
test('a new tab stays in the client only for the game itself',()=>{
 const game='https://bunnyhop.lol/?map=bhop_a';
 assert.equal(newWindowTarget('https://bunnyhop.lol/replay/x',game),'window');
 for(const u of ['https://discord.com/channels/1/2','https://discord.gg/bhoplol','https://www.twitch.tv/x']) assert.equal(newWindowTarget(u,game),'external');
 for(const u of ['http://example.com','file:///etc/passwd','javascript:alert(1)','bunnyhop-settings://app/index.html']) assert.equal(newWindowTarget(u,game),null);
 assert.equal(newWindowTarget('https://bunnyhop.lol/','https://discord.com/login'),null);
});
test('a link that starts the game leaves a second window for the game window',()=>{
 const at=p=>`https://bunnyhop.lol${p}`;
 for(const p of ['/?map=bhop_a','/?server=x','/?support','/maps','/maps/bhop_a','/u/abc','/ranks?style=sw','/servers','/daily/2026-12-21','/g/weekly','/stats']) assert.equal(childLink(at(p)),'game',p);
 for(const p of ['/','/?client=0.2.7']) assert.equal(childLink(at(p)),'focus',p);
 for(const p of ['/about','/privacy','/terms','/credits','/changelog','/custom-css','/avatar','/admin','/maps/tier/3','/how-to-bhop','/replay/x','/h2h/a/b','/?map=bhop_a&replay=pb','/api/auth/discord']) assert.equal(childLink(at(p)),null,p);
 for(const u of ['https://discord.com/login','https://evil.test/maps','bunnyhop-settings://app/index.html','']) assert.equal(childLink(u),null,u);
});
test('a sign-in page has keys to get back, and every other key is its own',()=>{
 assert.equal(isSignInUrl('https://discord.com/login'),true);
 for(const u of ['https://bunnyhop.lol/','https://discord.com.evil.test/','data:text/html,x','']) assert.equal(isSignInUrl(u),false);
 const press=(key,more={})=>signInKey({type:'keyDown',key,...more});
 assert.deepEqual(['Escape','F10','F11','a','ArrowLeft','F9'].map(k=>press(k)),['ask','settings','fullscreen',null,null,null]);
 assert.equal(press('ArrowLeft',{alt:true}),'back');
 for(const more of [{control:true},{isAutoRepeat:true},{type:'keyUp'},{shift:true}]) assert.equal(press('Escape',more),null);
});

test('only pages with nothing being played count as menus', () => {
  for (const url of ['https://bunnyhop.lol/', 'https://bunnyhop.lol/?client=bunnyhop-client%2F0.2.7', 'https://bunnyhop.lol/leaderboards', 'https://www.bunnyhop.lol/#x']) assert.equal(isMenuUrl(url), true, url);
  for (const url of ['https://bunnyhop.lol/?map=bhop_x', 'https://bunnyhop.lol/?client=a&server=b', 'https://bunnyhop.lol/?replay=1', 'https://discord.com/', 'data:text/html,x', '', undefined]) assert.equal(isMenuUrl(url), false, String(url));
});
