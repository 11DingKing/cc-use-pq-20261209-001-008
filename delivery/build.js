import {createHash} from 'node:crypto';
import {gzipSync,brotliCompressSync} from 'node:zlib';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {rollup} from 'rollup';

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function asset(raw,type,more={}) {
  return {type,bytes:raw.length,gzip:gzipSync(raw).length,br:brotliCompressSync(raw).length,
    sha256:hash(raw),...more};
}

export function staticClosure(entry,assets) {
  const known=new Set();
  const path=new Set();
  function visit(name) {
    if (known.has(name) || path.has(name)) return;
    const item=assets[name];
    if (!item || !item.imports) throw new Error('发布图缺少脚本依赖：'+name);
    path.add(name);
    for (const child of item.imports) visit(child);
    path.delete(name);
    known.add(name);
  }
  visit(entry);
  return [...known];
}

export async function assemble(directory,mode='split') {
  if (!['full','split'].includes(mode)) throw new Error('发布模式无效');
  const input=fileURLToPath(new URL('../ui/overview.js',import.meta.url));
  const output=await rollup({input,onwarn(warning){throw new Error(warning.message);}});
  const file=await readFile(new URL('../ui/cargo.css',import.meta.url));
  const css='cargo-'+hash(file).slice(0,16)+'.css';
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,css),file);
  const assets={[css]:asset(file,'text/css; charset=utf-8')};
  let entry;
  try {
    const generated=await output.generate({
      format:'es',entryFileNames:'[name]-[hash].js',chunkFileNames:'[name]-[hash].js',
      compact:true,inlineDynamicImports:mode==='full',
    });
    for (const chunk of generated.output) {
      if (chunk.type!=='chunk') throw new Error('生成了未知文件');
      const code=Buffer.from(chunk.code);
      if (chunk.isEntry) entry=chunk.fileName;
      assets[chunk.fileName]=asset(code,'text/javascript; charset=utf-8',{
        imports:chunk.imports,dynamic:chunk.dynamicImports,
        modules:Object.keys(chunk.modules).map(name=>name.split('/').at(-1)).sort(),
      });
      await writeFile(join(directory,chunk.fileName),code);
    }
  } finally {
    await output.close();
  }
  const initial=staticClosure(entry,assets);
  const initialGzip=initial.reduce((sum,name)=>sum+assets[name].gzip,0);
  const totalGzip=Object.values(assets).filter(item=>item.imports).reduce((sum,item)=>sum+item.gzip,0);
  const body={mode,entry,css,initial,initialGzip,totalGzip,assets};
  const manifest={...body,id:hash(JSON.stringify(body))};
  await writeFile(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  return manifest;
}
