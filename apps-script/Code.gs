/**
 * Despensa de Casa — servicio para la app Android.
 * Guarda el inventario en la hoja "Finanzas Asbai" y registra las compras del súper como gasto,
 * con el mismo formato que usa la app de Finanzas (pestañas Movimientos y Cuentas).
 *
 * Instalar: script.google.com → Proyecto nuevo → pega este archivo → ejecuta "instalar" →
 * Implementar → Nueva implementación → Aplicación web (Ejecutar como: Yo · Acceso: Cualquier usuario).
 * El primer teléfono que se conecta queda como dueño (su clave se guarda aquí).
 */

const VERSION = 1;
const TZ = 'America/Mexico_City';
const SHEET_ID = '1ld7PvhHSUIyTSkncLH3iXeUA-vx5ADswkL3nFJ4hrbY';   // Finanzas Asbai
const CAT_GASTO = 'Súper';                                         // categoría del presupuesto en Finanzas

const HEAD = {
  'Despensa inventario':   ['id','nombre','categoria','unidad','cantidad','usoQuincena','prioridad','precio','precioAurrera','precioChedraui','codigo','foto','enLista','creado','actualizado'],
  'Despensa movimientos':  ['fecha','hora','mes','quincena','itemId','producto','categoria','unidad','cambio','cantidad','motivo','precio','tienda','compraId'],
  'Despensa compras':      ['compraId','fecha','mes','quincena','tienda','cuenta','total','productos','detalle','movimientoId'],
  'Despensa diario':       ['Fecha','Año','Producto','Categoría','Unidad','Tengo','Uso por quincena','Faltante','Precio unitario','Costo del faltante'],
  'Despensa':              ['Fecha de cierre','Año','Quincena','Producto','Categoría','Unidad','Tenía al cierre','Uso por quincena','Compré en la quincena','Faltaba','Precio unitario','Costo de lo que faltaba']
};
// formato de Finanzas (no cambiar)
const FIN = {
  Movimientos: ['id','fecha','tipo','monto','origen','destino','categoria','concepto','pagoId','afectaSaldo','nota','notion'],
  Cuentas:     ['id','nombre','tipo','banco','saldo','limite','corte','diaPago','notas']
};

/* ---------------- web ---------------- */
function doGet() { return json_({ ok: true, service: 'despensa-casa', version: VERSION }); }

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const props = PropertiesService.getScriptProperties();
    const tok = props.getProperty('TOKEN');
    if (!req.token || String(req.token).length < 16) return json_({ ok: false, error: 'Falta la clave de la app' });
    if (!tok) props.setProperty('TOKEN', req.token);
    else if (tok !== req.token) return json_({ ok: false, error: 'Esta hoja ya está ligada a otro teléfono. Para cambiarlo ejecuta reiniciarClave en Apps Script.' });
    const writes = ['saveItem', 'setQty', 'deleteItem', 'purchase', 'batch', 'setList'];
    if (writes.indexOf(req.action) >= 0 && !lock.tryLock(60000)) return json_({ ok: false, busy: true, error: 'La hoja está ocupada. Intenta en unos segundos.' });
    switch (req.action) {
      case 'ping':       return json_({ ok: true, version: VERSION });
      case 'load':       return json_(load_());
      case 'saveItem':   return json_(saveItem_(req.item));
      case 'setQty':     return json_(setQty_(req.id, req.cantidad, req.motivo));
      case 'setList':    return json_(setList_(req.id, req.enLista));
      case 'deleteItem': return json_(deleteItem_(req.id));
      case 'purchase':   return json_(purchase_(req));
      case 'batch':      return json_(batch_(req.ops || []));
      case 'resumen':    return json_(resumen_());
      default:           return json_({ ok: false, error: 'Acción desconocida: ' + req.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally { try { lock.releaseLock(); } catch (x) {} }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------------- hoja ---------------- */
let SS_ = null;
const SS = () => SS_ || (SS_ = SpreadsheetApp.openById(SHEET_ID));
function sh_(n) {
  const head = HEAD[n] || FIN[n];
  let s = SS().getSheetByName(n);
  if (!s) {
    s = SS().insertSheet(n);
    s.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#dbeafe');
    s.setFrozenRows(1);
  } else if (HEAD[n] && s.getLastColumn() < head.length) {
    if (s.getMaxColumns() < head.length) s.insertColumnsAfter(s.getMaxColumns(), head.length - s.getMaxColumns());
    s.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#dbeafe');
  }
  return s;
}
function rows_(n) {
  const s = sh_(n); const v = s.getDataRange().getValues(); const h = v.shift() || [];
  const out = [];
  v.forEach((r, i) => { if (r[0] === '' || r[0] === null) return; const o = { _row: i + 2 }; h.forEach((k, j) => o[k] = r[j]); out.push(o); });
  return out;
}
function rowOf_(n, o) { return (HEAD[n] || FIN[n]).map(k => o[k] === undefined || o[k] === null ? '' : o[k]); }
function add_(n, o) { sh_(n).appendRow(rowOf_(n, o)); }
function addMany_(n, list) {
  if (!list.length) return; const s = sh_(n); const w = (HEAD[n] || FIN[n]).length;
  s.getRange(s.getLastRow() + 1, 1, list.length, w).setValues(list.map(o => rowOf_(n, o)));
}
function upd_(n, o) { const w = (HEAD[n] || FIN[n]).length; sh_(n).getRange(o._row, 1, 1, w).setValues([rowOf_(n, o)]); }
const uid_ = p => p + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
const num = x => Math.round((Number(x) || 0) * 100) / 100;
const fmt_ = (d, f) => Utilities.formatDate(d, TZ, f || 'yyyy-MM-dd');
function D_(s) {
  if (s instanceof Date) return new Date(s.getFullYear(), s.getMonth(), s.getDate());
  const p = String(s).slice(0, 10).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]);
}
const hoy_ = () => D_(fmt_(new Date()));
const money_ = x => '$' + num(x).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---------------- quincenas (igual que Finanzas: pago el 15 y el 30) ---------------- */
const lastDay_ = (y, m) => new Date(y, m + 1, 0).getDate();
const ymd_ = (y, m, d) => { const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12; return new Date(yy, mm, Math.min(d, lastDay_(yy, mm))); };
const payEnd_ = (y, m) => ymd_(y, m, 30);
function paydayFor_(d) {
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate(), e = payEnd_(y, m).getDate();
  if (day >= e) return new Date(y, m, e);
  if (day >= 15) return new Date(y, m, 15);
  return payEnd_(y, m - 1);
}
function nextPayday_(p) { return p.getDate() === 15 ? payEnd_(p.getFullYear(), p.getMonth()) : new Date(p.getFullYear(), p.getMonth() + 1, 15); }
function cfgFin_(k) { try { const r = rows_('Config').find(x => x.clave === k); return r ? r.valor : ''; } catch (e) { return ''; } }
function quincena_(d) {
  let q0 = paydayFor_(d || hoy_());
  if (!d) { const np = cfgFin_('nominaPayday'); if (np && D_(np) > q0 && D_(np) <= hoy_()) q0 = D_(np); }
  const q1 = nextPayday_(q0);
  return { q0: q0, q1: q1, etiqueta: etiquetaQ_(q0) };
}
const MESES = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
function etiquetaQ_(q0) {               // quincena que empieza con el pago del 15 o del 30
  return q0.getDate() === 15 ? fmt_(q0, 'yyyy-MM') + ' Q2' : fmt_(new Date(q0.getFullYear(), q0.getMonth() + 1, 1), 'yyyy-MM') + ' Q1';
}
function nombreQ_(et) {                 // "2026-12 Q1" → "1ª quincena dic 2026"
  const p = et.split(' '); const ym = p[0].split('-');
  return (p[1] === 'Q1' ? '1ª' : '2ª') + ' quincena ' + MESES[Number(ym[1]) - 1] + ' ' + ym[0];
}

/* ---------------- inventario ---------------- */
function item_(r) {
  return { id: r.id, nombre: String(r.nombre), categoria: String(r.categoria || 'Otros'), unidad: String(r.unidad || 'pza'),
    cantidad: num(r.cantidad), usoQuincena: num(r.usoQuincena), prioridad: String(r.prioridad || 'normal'),
    precio: num(r.precio), precioAurrera: num(r.precioAurrera), precioChedraui: num(r.precioChedraui),
    codigo: String(r.codigo || ''), foto: String(r.foto || ''), enLista: r.enLista === 'si' || r.enLista === true,
    creado: r.creado instanceof Date ? fmt_(r.creado) : String(r.creado || ''), actualizado: String(r.actualizado || '') };
}
function findItem_(id) { const r = rows_('Despensa inventario').find(x => x.id === id); if (!r) throw new Error('No encontré ese producto'); return r; }
function log_(it, cambio, motivo, extra) {
  const d = new Date(); const q = quincena_(hoy_());
  add_('Despensa movimientos', Object.assign({ fecha: fmt_(d), hora: fmt_(d, 'HH:mm'), mes: fmt_(d, 'yyyy-MM'), quincena: q.etiqueta,
    itemId: it.id, producto: it.nombre, categoria: it.categoria, unidad: it.unidad, cambio: num(cambio), cantidad: num(it.cantidad), motivo: motivo,
    precio: mejorPrecio_(it) || '' }, extra || {}));
}
function mejorPrecio_(it) {
  const ps = [num(it.precioAurrera), num(it.precioChedraui), num(it.precio)].filter(x => x > 0);
  return ps.length ? Math.min.apply(null, ps) : 0;
}
const ITEM_FIELDS = ['nombre','categoria','unidad','cantidad','usoQuincena','prioridad','precio','precioAurrera','precioChedraui','codigo','foto','enLista'];
function saveItem_(x) {
  if (!x || !String(x.nombre || '').trim()) throw new Error('Falta el nombre del producto');
  if (x.foto && String(x.foto).length > 45000) throw new Error('La foto es muy grande');
  const now = fmt_(new Date(), "yyyy-MM-dd'T'HH:mm");
  const list = rows_('Despensa inventario');
  let r = x.id ? list.find(i => i.id === x.id) : null;
  if (!r && x.codigo) r = list.find(i => i.codigo && String(i.codigo) === String(x.codigo));
  if (!r) {
    const o = { id: x.id || uid_('it'), creado: fmt_(new Date()), actualizado: now };
    ITEM_FIELDS.forEach(k => o[k] = x[k] === undefined ? '' : x[k]);
    o.nombre = String(o.nombre).trim(); o.cantidad = num(o.cantidad); o.usoQuincena = num(o.usoQuincena);
    o.enLista = x.enLista ? 'si' : 'no'; o.prioridad = o.prioridad || 'normal'; o.categoria = o.categoria || 'Otros'; o.unidad = o.unidad || 'pza';
    add_('Despensa inventario', o);
    log_(o, o.cantidad, 'inicial');
    return { ok: true, item: item_(o) };
  }
  const antes = num(r.cantidad);
  ITEM_FIELDS.forEach(k => { if (x[k] !== undefined) r[k] = x[k]; });
  r.cantidad = num(r.cantidad); r.usoQuincena = num(r.usoQuincena); r.enLista = (x.enLista === undefined ? r.enLista : (x.enLista ? 'si' : 'no'));
  r.actualizado = now; upd_('Despensa inventario', r);
  const d = num(r.cantidad - antes); if (d) log_(r, d, d < 0 ? 'consumo' : 'ajuste');
  return { ok: true, item: item_(r) };
}
function setQty_(id, cantidad, motivo) {
  const r = findItem_(id); const antes = num(r.cantidad); const q = Math.max(0, num(cantidad));
  r.cantidad = q; r.actualizado = fmt_(new Date(), "yyyy-MM-dd'T'HH:mm"); upd_('Despensa inventario', r);
  const d = num(q - antes); if (d) log_(r, d, motivo || (d < 0 ? 'consumo' : 'ajuste'));
  return { ok: true, item: item_(r) };
}
function setList_(id, en) { const r = findItem_(id); r.enLista = en ? 'si' : 'no'; upd_('Despensa inventario', r); return { ok: true, item: item_(r) }; }
function deleteItem_(id) {
  const r = rows_('Despensa inventario').find(x => x.id === id); if (!r) return { ok: true };
  sh_('Despensa inventario').deleteRow(r._row); return { ok: true };
}
function batch_(ops) {
  const out = [];
  ops.forEach(op => {
    try {
      if (op.action === 'saveItem') out.push(saveItem_(op.item));
      else if (op.action === 'setQty') out.push(setQty_(op.id, op.cantidad, op.motivo));
      else if (op.action === 'setList') out.push(setList_(op.id, op.enLista));
      else if (op.action === 'deleteItem') out.push(deleteItem_(op.id));
      else if (op.action === 'purchase') out.push(purchase_(op));
      else out.push({ ok: false, error: 'Acción desconocida' });
    } catch (e) { out.push({ ok: false, error: String(e.message || e) }); }
  });
  return { ok: true, results: out };
}

/* ---------------- compras → gasto en Finanzas ---------------- */
function cuentas_() {
  try { return rows_('Cuentas').map(c => ({ id: c.id, nombre: c.nombre, tipo: c.tipo, banco: c.banco, saldo: num(c.saldo), notas: String(c.notas || '') })); }
  catch (e) { return []; }
}
function mover_(id, delta) {           // igual que Finanzas: positivo = entra dinero (o baja deuda en crédito)
  const c = rows_('Cuentas').find(x => x.id === id); if (!c) return;
  c.saldo = num(c.tipo === 'credito' ? num(c.saldo) - delta : num(c.saldo) + delta);
  sh_('Cuentas').getRange(c._row, 1, 1, FIN.Cuentas.length).setValues([FIN.Cuentas.map(k => c[k] === undefined ? '' : c[k])]);
}
function purchase_(req) {
  const items = req.items || [];
  if (!items.length && !num(req.extra)) throw new Error('No hay productos en la compra');
  const tienda = String(req.tienda || 'Súper');
  const cuenta = String(req.cuenta || '');
  if (cuenta && cuenta !== 'efectivo' && !rows_('Cuentas').some(c => c.id === cuenta)) throw new Error('No encontré esa forma de pago en Finanzas');
  const fecha = req.fecha || fmt_(new Date());
  const q = quincena_(D_(fecha)); const compraId = uid_('cp');
  const inv = rows_('Despensa inventario'); let total = 0; const det = [];
  items.forEach(x => {
    const r = inv.find(i => i.id === x.id); if (!r) return;
    const cant = num(x.cantidad), precio = num(x.precio);
    r.cantidad = num(num(r.cantidad) + cant); r.enLista = 'no';
    if (precio > 0) {
      r.precio = precio;
      if (/aurrer/i.test(tienda)) r.precioAurrera = precio;
      else if (/chedraui/i.test(tienda)) r.precioChedraui = precio;
    }
    r.actualizado = fmt_(new Date(), "yyyy-MM-dd'T'HH:mm"); upd_('Despensa inventario', r);
    const costo = num(cant * precio); total += costo;
    det.push(r.nombre + ' ' + cant + ' ' + r.unidad + (precio ? ' × ' + money_(precio) : ''));
    log_(r, cant, 'compra', { precio: precio || '', tienda: tienda, compraId: compraId });
  });
  const extra = num(req.extra); if (extra > 0) { total += extra; det.push('Otros productos ' + money_(extra)); }
  total = num(req.total ? req.total : total);
  let movId = '';
  if (total > 0 && req.registrarGasto !== false) {
    movId = uid_('mv').slice(0, 11);
    if (cuenta && cuenta !== 'efectivo') mover_(cuenta, -total);
    const n = items.length;
    sh_('Movimientos').appendRow(FIN.Movimientos.map(k => ({ id: movId, fecha: fecha, tipo: 'gasto', monto: total, origen: cuenta === 'efectivo' ? '' : cuenta, destino: '',
      categoria: CAT_GASTO, concepto: 'Súper ' + tienda + ' (' + n + ' producto' + (n === 1 ? '' : 's') + ')', pagoId: '', afectaSaldo: 'si',
      nota: req.fueraPlan ? 'Fuera de presupuesto' : 'Despensa ' + compraId, notion: '' })[k]));
  }
  add_('Despensa compras', { compraId: compraId, fecha: fecha, mes: fecha.slice(0, 7), quincena: q.etiqueta, tienda: tienda, cuenta: cuenta, total: total,
    productos: items.length, detalle: det.join('; ').slice(0, 45000), movimientoId: movId });
  return { ok: true, compraId: compraId, total: total, movimientoId: movId, presupuesto: presupuesto_() };
}
function presupuesto_() {
  const Q = quincena_();
  let monto = 0; try { const p = rows_('Presupuesto').find(r => r.categoria === CAT_GASTO); monto = p ? num(p.montoQuincena) : 0; } catch (e) {}
  let gastado = 0;
  try { rows_('Movimientos').forEach(m => { if (m.tipo === 'gasto' && m.categoria === CAT_GASTO) { const f = D_(m.fecha); if (f >= Q.q0 && f < Q.q1) gastado += num(m.monto); } }); } catch (e) {}
  return { categoria: CAT_GASTO, monto: monto, gastado: num(gastado), disponible: num(monto - gastado),
    inicio: fmt_(Q.q0), siguiente: fmt_(Q.q1), quincena: nombreQ_(Q.etiqueta), diasRest: Math.max(0, Math.round((Q.q1 - hoy_()) / 864e5)) };
}

/* ---------------- consumo real (de los movimientos) ---------------- */
function consumo_(dias) {
  const lim = new Date(hoy_().getTime() - dias * 864e5); const out = {};
  rows_('Despensa movimientos').forEach(m => {
    const f = D_(m.fecha); if (f < lim) return;
    const o = out[m.itemId] || (out[m.itemId] = { consumido: 0, primero: f });
    if (f < o.primero) o.primero = f;
    if (m.motivo === 'consumo') o.consumido += -num(m.cambio);
  });
  const h = hoy_(); Object.keys(out).forEach(k => { const o = out[k]; o.dias = Math.max(1, Math.round((h - o.primero) / 864e5) + 1); o.porQuincena = num(o.consumido / o.dias * 15); delete o.primero; });
  return out;
}

function load_() {
  const items = rows_('Despensa inventario').map(item_);
  const c = consumo_(60);
  items.forEach(i => { const k = c[i.id]; if (k && k.dias >= 7 && k.consumido > 0) { i.usoReal = k.porQuincena; i.diasObservados = k.dias; } });
  const compras = rows_('Despensa compras').slice(-10).reverse().map(r => ({ fecha: String(r.fecha).slice(0, 10), tienda: r.tienda, total: num(r.total), productos: r.productos, cuenta: r.cuenta }));
  return { ok: true, version: VERSION, hoy: fmt_(hoy_()), items: items, cuentas: cuentas_(), cuentaNomina: cfgFin_('cuentaNomina') || '',
    presupuesto: presupuesto_(), compras: compras, hoja: 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/edit' };
}

/* ---------------- resumen por quincena y por mes ---------------- */
function resumen_() {
  const inv = {}; rows_('Despensa inventario').forEach(r => inv[r.id] = r);
  const porQ = {}, porM = {};
  const bucket = (map, k) => map[k] || (map[k] = { clave: k, consumo: 0, compras: 0, numCompras: 0, cats: {}, top: {} });
  rows_('Despensa movimientos').forEach(m => {
    if (m.motivo !== 'consumo') return;
    const u = -num(m.cambio); const precio = num(m.precio) || (inv[m.itemId] ? mejorPrecio_(inv[m.itemId]) : 0); const v = num(u * precio);
    [bucket(porQ, String(m.quincena)), bucket(porM, String(m.mes))].forEach(b => {
      b.consumo += v; b.cats[m.categoria] = num((b.cats[m.categoria] || 0) + v);
      const t = b.top[m.producto] || (b.top[m.producto] = { producto: m.producto, unidad: m.unidad, cantidad: 0, valor: 0 });
      t.cantidad = num(t.cantidad + u); t.valor = num(t.valor + v);
    });
  });
  rows_('Despensa compras').forEach(c => {
    [bucket(porQ, String(c.quincena)), bucket(porM, String(c.mes))].forEach(b => { b.compras += num(c.total); b.numCompras++; });
  });
  const fin = (map, nombre) => Object.keys(map).sort().reverse().slice(0, 12).map(k => {
    const b = map[k];
    return { clave: k, nombre: nombre(k), consumo: num(b.consumo), compras: num(b.compras), numCompras: b.numCompras, categorias: b.cats,
      top: Object.keys(b.top).map(x => b.top[x]).sort((a, c) => c.valor - a.valor || c.cantidad - a.cantidad).slice(0, 8) };
  });
  return { ok: true, quincenas: fin(porQ, nombreQ_), meses: fin(porM, k => { const p = k.split('-'); return MESES[Number(p[1]) - 1] + ' ' + p[0]; }) };
}

/* ---------------- tareas automáticas ---------------- */
function instalar() {
  sh_('Despensa inventario'); sh_('Despensa movimientos'); sh_('Despensa compras'); sh_('Despensa diario'); sh_('Despensa');
  ScriptApp.getProjectTriggers().forEach(t => { if (['nocturno', 'manana'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('nocturno').timeBased().everyDays(1).atHour(22).nearMinute(30).inTimezone(TZ).create();
  ScriptApp.newTrigger('manana').timeBased().everyDays(1).atHour(7).nearMinute(0).inTimezone(TZ).create();
  CalendarApp.getDefaultCalendar();
  return 'Listo: guardado diario 22:30, cierre de quincena automático y recordatorio del súper el día después de cada quincena.';
}
function reiniciarClave() { PropertiesService.getScriptProperties().deleteProperty('TOKEN'); }

/** 22:30: foto diaria del inventario y, si hoy es día de pago, cierre de la quincena. */
function nocturno() {
  const h = hoy_(); const f = fmt_(h);
  const items = rows_('Despensa inventario').map(item_);
  if (!items.length) return;
  const diario = sh_('Despensa diario');
  const ya = diario.getLastRow() > 1 && diario.getRange(2, 1, diario.getLastRow() - 1, 1).getDisplayValues().some(r => r[0] === f);
  const orden = items.slice().sort((a, b) => a.categoria.localeCompare(b.categoria) || a.nombre.localeCompare(b.nombre));
  if (!ya) addMany_('Despensa diario', orden.map(i => { const fal = faltante_(i); const p = mejorPrecio_(i);
    return { 'Fecha': f, 'Año': h.getFullYear(), 'Producto': i.nombre, 'Categoría': i.categoria, 'Unidad': i.unidad, 'Tengo': i.cantidad, 'Uso por quincena': i.usoQuincena,
      'Faltante': fal, 'Precio unitario': p || '', 'Costo del faltante': p ? num(p * fal) : '' }; }));
  if (paydayFor_(h).getTime() === h.getTime()) cierreQuincena_(h, orden);
}
function cierreQuincena_(h, items) {
  const f = fmt_(h); const props = PropertiesService.getScriptProperties();
  if (props.getProperty('CIERRE_' + f)) return;
  const q0 = paydayFor_(new Date(h.getTime() - 864e5)); const et = etiquetaQ_(q0);
  const compras = {}; rows_('Despensa movimientos').forEach(m => { if (m.motivo === 'compra' && String(m.quincena) === et) compras[m.itemId] = num((compras[m.itemId] || 0) + num(m.cambio)); });
  addMany_('Despensa', items.map(i => { const fal = faltante_(i); const p = mejorPrecio_(i);
    return { 'Fecha de cierre': f, 'Año': h.getFullYear(), 'Quincena': nombreQ_(et), 'Producto': i.nombre, 'Categoría': i.categoria, 'Unidad': i.unidad,
      'Tenía al cierre': i.cantidad, 'Uso por quincena': i.usoQuincena, 'Compré en la quincena': compras[i.id] || 0, 'Faltaba': fal,
      'Precio unitario': p || '', 'Costo de lo que faltaba': p ? num(p * fal) : '' }; }));
  props.setProperty('CIERRE_' + f, '1');
}
function faltante_(i) {
  const n = Math.max(0, num(i.usoQuincena) - num(i.cantidad)); if (!n) return 0;
  return /^(kg|g|l|ml)$/i.test(i.unidad) ? Math.ceil(n * 10) / 10 : Math.ceil(n - 1e-9);
}

/** 7:00: el día después de cada quincena, evento en tu calendario con la lista sugerida y el presupuesto. */
function manana() {
  const h = hoy_(); const ayer = new Date(h.getTime() - 864e5);
  if (paydayFor_(ayer).getTime() !== ayer.getTime()) return;
  const props = PropertiesService.getScriptProperties(); const k = 'SUPER_' + fmt_(h);
  if (props.getProperty(k)) return;
  const l = sugerir_(rows_('Despensa inventario').map(item_), consumo_(60)); const pre = presupuesto_();
  const linea = x => '• ' + x.nombre + ': ' + x.comprar + ' ' + x.unidad + (x.costo ? ' (' + money_(x.costo) + ')' : '');
  let d = 'Presupuesto de súper: ' + money_(pre.monto) + ' · ya gastado: ' + money_(pre.gastado) + ' · disponible: ' + money_(pre.disponible) + '\n\n';
  d += 'COMPRAR ESTA QUINCENA (' + money_(l.totalAhora) + ')\n' + (l.ahora.map(linea).join('\n') || '• Nada urgente') + '\n';
  if (l.espera.length) d += '\nPUEDE ESPERAR A LA OTRA QUINCENA\n' + l.espera.map(linea).join('\n') + '\n';
  if (l.opcional.length) d += '\nSI TE SOBRA PRESUPUESTO\n' + l.opcional.map(linea).join('\n') + '\n';
  if (l.sinPrecio) d += '\n' + l.sinPrecio + ' producto(s) sin precio: el total puede ser mayor.';
  const titulo = l.ahora.length ? '🛒 Súper de la quincena: ' + l.ahora.length + ' productos, ' + money_(l.totalAhora) : '🛒 Súper: no falta nada urgente';
  const ini = new Date(h.getFullYear(), h.getMonth(), h.getDate(), 9, 0);
  const ev = CalendarApp.getDefaultCalendar().createEvent(titulo, ini, new Date(ini.getTime() + 30 * 60000), { description: d });
  ev.removeAllReminders(); ev.addPopupReminder(0);
  props.setProperty(k, '1');
}

/** Misma lógica que la app: qué comprar ahora, qué puede esperar y qué es opcional. */
function sugerir_(items, cons) {
  const H = 15; const res = { ahora: [], espera: [], opcional: [], totalAhora: 0, sinPrecio: 0 };
  items.forEach(i => {
    const k = cons[i.id]; const uso = k && k.dias >= 7 && k.consumido > 0 ? (k.dias >= 15 ? k.porQuincena : (k.porQuincena + i.usoQuincena) / 2) : i.usoQuincena;
    if (!(uso > 0) && !i.enLista) return;
    const rate = uso / H; const dura = rate > 0 ? i.cantidad / rate : Infinity;
    const meta = uso * (i.prioridad === 'indispensable' ? 1.25 : 1);
    let comprar = Math.max(0, meta - i.cantidad); if (i.enLista && !comprar) comprar = 1;
    comprar = /^(kg|g|l|ml)$/i.test(i.unidad) ? Math.ceil(comprar * 10) / 10 : Math.ceil(comprar - 1e-9);
    const p = mejorPrecio_(i); const x = { nombre: i.nombre, unidad: i.unidad, comprar: comprar, costo: p ? num(p * comprar) : 0 };
    if (!comprar) return;
    if (i.prioridad === 'opcional' && !i.enLista) res.opcional.push(x);
    else if (i.enLista || dura < H || i.cantidad <= 0) { res.ahora.push(x); res.totalAhora += x.costo; if (!p) res.sinPrecio++; }
    else if (dura < 2 * H) res.espera.push(x);
  });
  res.totalAhora = num(res.totalAhora); return res;
}
