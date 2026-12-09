import {mkdir,open,readFile,rename,rm} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {CargoError,proof,requireCargo} from '../journey/schema.js';

export async function atomicWrite(path,content) {
  const temporary=path+'.'+randomUUID();
  let handle;
  try {
    handle=await open(temporary,'wx',0o600);
    await handle.writeFile(content,'utf8');
    await handle.sync();
    await handle.close();
    handle=null;
    await rename(temporary,path);
  } finally {
    if (handle) await handle.close();
    await rm(temporary,{force:true});
  }
}

export async function archive(filename,definition,writer=atomicWrite) {
  if (!filename) return {entries:[], async save() {}};
  const file=resolve(filename);
  await mkdir(dirname(file),{recursive:true});
  let raw;
  try {
    raw=await readFile(file,'utf8');
  } catch (error) {
    if (error.code!=='ENOENT') throw error;
  }
  let entries=[];
  if (raw!==undefined) {
    let value;
    try {
      value=JSON.parse(raw);
    } catch {
      throw new CargoError('ARCHIVE','存档无法解析',500);
    }
    requireCargo(value?.format===1 && value.definition===definition &&
      Array.isArray(value.entries) && value.entries.length<=2000 && proof(value.entries)===value.digest,
      'ARCHIVE','存档与货单目录不一致或已损坏',500);
    entries=value.entries;
  }
  return {
    entries,
    async save(next) {
      requireCargo(next.length<=2000,'ARCHIVE_FULL','交接档案已满',507);
      const record={format:1,definition,entries:next,digest:proof(next)};
      try {
        await writer(file,JSON.stringify(record)+'\n');
      } catch {
        throw new CargoError('PERSIST','交接未保存，可以按原确认编号重试',503);
      }
    },
  };
}
