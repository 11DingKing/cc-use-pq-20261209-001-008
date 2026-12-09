import {createHash} from 'node:crypto';

export class CargoError extends Error {
  constructor(code,message,status=400,detail) {
    super(message);
    this.code=code;
    this.status=status;
    this.detail=detail;
  }
}

export function requireCargo(ok,code,message,status=400,detail) {
  if (!ok) throw new CargoError(code,message,status,detail);
}

export function fields(value,keys,name) {
  requireCargo(value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key)),'INPUT',name+'字段不符合约定');
  return value;
}

export function integer(value,low,high,name) {
  requireCargo(Number.isSafeInteger(value) && value>=low && value<=high,'INPUT',name+'超过有效范围');
  return value;
}

export function code(value,name) {
  requireCargo(typeof value==='string' && /^[a-z][a-z0-9-]{0,47}$/.test(value),'INPUT',name+'格式不正确');
  return value;
}

export function scanCode(value) {
  requireCargo(typeof value==='string' && value.length<=48,'INPUT','扫码内容无效');
  const normalized=value.normalize('NFKC').trim().toUpperCase();
  requireCargo(/^C\d{5}$/.test(normalized),'INPUT','请使用 C 开头的五位货件标签');
  return normalized;
}

export function minute(value) {
  return integer(value,0,10080,'业务时刻');
}

export function proof(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function proofId(value) {
  requireCargo(typeof value==='string' && /^[a-f0-9]{64}$/.test(value),'INPUT','交接预览指纹无效');
  return value;
}

export const kinds=Object.freeze(['standard','cool','priority']);
export const actions=Object.freeze(['load','receive','hold','release','return']);
export const phases=Object.freeze(['waiting','airborne','arrived','held','returning','finished']);
export const reasons=Object.freeze(['damage','document','cleared','approved']);

function selection(row) {
  fields(row,['barcode','action','reason','leg'],'扫描项');
  requireCargo(actions.includes(row.action),'INPUT','未知交接动作');
  const reason=row.reason ?? '';
  const leg=row.leg ?? '';
  requireCargo(row.action==='hold' ? ['damage','document'].includes(reason) :
    row.action==='return' ? reason==='approved' && /^[a-z][a-z0-9-]{0,47}$/.test(leg) :
    row.action==='release' ? reason==='cleared' : reason==='','INPUT','动作、交接原因或退运航段不匹配');
  requireCargo(row.action==='return' || leg==='','INPUT','只有退运动作可以指定航段');
  return {barcode:scanCode(row.barcode),action:row.action,reason,...(leg ? {leg}: {})};
}

export function draftOf(input) {
  fields(input,['station','at','lines'],'交接草稿');
  requireCargo(Array.isArray(input.lines) && input.lines.length>=1 &&
    input.lines.length<=16,'INPUT','交接草稿应包含一至十六项');
  return {station:code(input.station,'站点'),at:minute(input.at),lines:input.lines.map(selection)};
}

export function commitOf(input) {
  fields(input,['requestId','draft','proof'],'交接确认');
  return {requestId:code(input.requestId,'确认编号'),draft:draftOf(input.draft),proof:proofId(input.proof)};
}
