import {resolve} from 'node:path';
import {assemble} from './delivery/build.js';
import {launch} from './desk/http.js';

async function main() {
  const [mode='serve',directory='build']=process.argv.slice(2);
  if (mode==='build') {
    const item=await assemble(resolve(directory));
    console.log('发布 '+item.id+' · 首屏脚本 gzip '+item.initialGzip+' B');
  } else if (mode==='verify') {
    const {verify}=await import('./checks/acceptance.js');
    await verify(resolve(directory==='build'?'observations':directory));
  } else if (mode==='serve') {
    const service=await launch(resolve(directory),{
      port:Number(process.env.PORT ?? 4173),filename:process.env.CARGO_ARCHIVE ?? 'custody.json',
    });
    console.log('货运交接台 '+service.url);
    for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{void service.close();});
  } else throw new Error('请选择 build、verify 或 serve');
}

main().catch(error=>{
  console.error(error);
  process.exitCode=1;
});
