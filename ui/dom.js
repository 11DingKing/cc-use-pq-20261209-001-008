export function node(tag,text='',attrs={}) {
  const element=document.createElement(tag);
  element.textContent=text;
  for (const [name,value] of Object.entries(attrs)) element.setAttribute(name,value);
  return element;
}

export function button(text,run,attrs={}) {
  const element=node('button',text,{type:'button',...attrs});
  element.addEventListener('click',run);
  return element;
}

export function label(title,control) {
  const wrap=node('label',title);
  wrap.append(control);
  return wrap;
}

export function select(id,items) {
  const control=node('select','',{id});
  fill(control,items);
  return control;
}

export function fill(control,items) {
  const selected=control.value;
  control.replaceChildren(...items.map(({id,label})=>node('option',label,{value:id})));
  if (items.some(option=>option.id===selected)) control.value=selected;
}

export function listTable(headers,rows) {
  const table=node('table');
  const titles=node('tr');
  for (const header of headers) titles.append(node('th',header,{scope:'col'}));
  const thead=node('thead');
  thead.append(titles);
  const tbody=node('tbody');
  for (const values of rows) {
    const row=node('tr');
    for (const value of values) row.append(value instanceof HTMLElement ? value : node('td',String(value)));
    tbody.append(row);
  }
  table.append(thead,tbody);
  return table;
}

export async function api(path,{signal,data}={}) {
  const answer=await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{}),
  });
  const body=await answer.json();
  if (!answer.ok) throw Object.assign(new Error(body.message),body,{status:answer.status});
  return body;
}
