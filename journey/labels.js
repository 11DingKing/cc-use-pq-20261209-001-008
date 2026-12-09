export function minuteText(value) {
  const day=Math.floor(value/1440)+1;
  const hour=Math.floor((value%1440)/60).toString().padStart(2,'0');
  const minutes=(value%60).toString().padStart(2,'0');
  return '第'+day+'日 '+hour+':'+minutes+' UTC';
}

export const phaseLabel=Object.freeze({waiting:'待装机',airborne:'已交运',arrived:'中转已收',
  held:'暂停办理',returning:'退运待发',finished:'到站结清'});
export const actionLabel=Object.freeze({load:'装机交运',receive:'到站接收',hold:'转暂停',release:'复核解封',
  return:'批准退回'});
export const kindLabel=Object.freeze({standard:'普货',cool:'温控',priority:'优先'});
