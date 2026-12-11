/**
 * Planificador: decide CUANDO buscar y cuantas busquedas se pueden gastar.
 * Lo usan dos programas con la misma logica:
 *   - buscar-empleos.js (en GitHub Actions)  -> require('./planificador.js')
 *   - el panel web                           -> <script src="planificador.js">
 * Sin dependencias. Todas las horas son hora de Ecuador (America/Guayaquil).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Planificador = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TZ = 'America/Guayaquil';
  const HORA_MIN = 6;   // el flujo de GitHub solo se despierta entre las 06:00 y las 22:59
  const HORA_MAX = 22;

  const HORARIO_POR_DEFECTO = {
    activo: true,
    horaInicio: 8,
    horaFin: 20,
    cadaHoras: 3,
    dias: [0, 1, 2, 3, 4, 5, 6], // 0 = domingo
    busquedasPorCorrida: 1,
    completaPrimera: true,       // la primera corrida del dia usa todas las busquedas
  };

  // ------------------------------------------------------------ fechas

  function ahoraEC(d) {
    d = d || new Date();
    const p = {};
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(d).forEach((x) => { p[x.type] = x.value; });
    const fecha = `${p.year}-${p.month}-${p.day}`;
    return { fecha, hora: parseInt(p.hour, 10), minuto: parseInt(p.minute, 10), dow: dowDe(fecha) };
  }

  function dowDe(fecha) {
    const [y, m, d] = fecha.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  }

  function sumarDias(fecha, n) {
    const [y, m, d] = fecha.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }

  // fechas desde "desde" (incluida) hasta "hasta" (excluida)
  function listaDias(desde, hasta) {
    const out = [];
    for (let f = desde, i = 0; f < hasta && i < 400; f = sumarDias(f, 1), i++) out.push({ fecha: f, dow: dowDe(f) });
    return out;
  }

  // ------------------------------------------------------------ horario

  function entero(v, min, max, porDefecto) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return porDefecto;
    return Math.min(max, Math.max(min, n));
  }

  function normalizarHorario(h) {
    h = Object.assign({}, HORARIO_POR_DEFECTO, h || {});
    const dias = Array.isArray(h.dias) ? [...new Set(h.dias.map(Number).filter((x) => x >= 0 && x <= 6))] : HORARIO_POR_DEFECTO.dias;
    return {
      activo: h.activo !== false,
      horaInicio: entero(h.horaInicio, HORA_MIN, HORA_MAX, 8),
      horaFin: entero(h.horaFin, HORA_MIN, HORA_MAX, 20),
      cadaHoras: entero(h.cadaHoras, 1, 12, 3),
      dias: dias.sort(),
      busquedasPorCorrida: entero(h.busquedasPorCorrida, 1, 3, 1),
      completaPrimera: h.completaPrimera !== false,
    };
  }

  function horasDeCorrida(h) {
    if (!h.activo || h.horaFin < h.horaInicio) return [];
    const out = [];
    for (let x = h.horaInicio; x <= h.horaFin; x += h.cadaHoras) out.push(x);
    return out;
  }

  // busquedas que gasta un dia completo; nCompleta = cuantas busquedas hay en config.json
  function costeCorrida(h, nCompleta, esPrimera) {
    const n = Math.min(h.busquedasPorCorrida, nCompleta);
    return (h.completaPrimera && esPrimera) ? nCompleta : n;
  }

  function costeDia(h, nCompleta, horasYaPasadas) {
    // horasYaPasadas: horas de corrida que ya no cuentan (hoy). Si se saltaron todas las anteriores,
    // la "primera del dia" ya ocurrio y las demas son corridas normales.
    const horas = horasDeCorrida(h);
    let total = 0;
    horas.forEach((hr, i) => {
      if (horasYaPasadas && hr <= horasYaPasadas.hasta) return;
      const esPrimera = i === 0 && !(horasYaPasadas && horasYaPasadas.yaBusco);
      total += costeCorrida(h, nCompleta, esPrimera);
    });
    return total;
  }

  /**
   * Cuanto gastaria este horario desde hoy hasta el dia anterior a la renovacion.
   * ctx: { ahora, renovacion ('YYYY-MM-DD'), nCompleta, gastadasHoy }
   */
  function proyeccion(h, ctx) {
    const dias = listaDias(ctx.ahora.fecha, ctx.renovacion);
    let total = 0;
    let diasActivos = 0;
    dias.forEach((d, i) => {
      if (!h.dias.includes(d.dow)) return;
      const hoy = i === 0;
      const c = hoy
        ? costeDia(h, ctx.nCompleta, { hasta: ctx.ahora.hora, yaBusco: (ctx.gastadasHoy || 0) > 0 })
        : costeDia(h, ctx.nCompleta, null);
      if (c > 0) diasActivos++;
      total += c;
    });
    return { total, diasActivos, diasRestantes: dias.length };
  }

  /** Errores de validacion. Devuelve { errores:[], avisos:[], proy, disponible } */
  function validar(horarioCrudo, ctx) {
    const h = normalizarHorario(horarioCrudo);
    const errores = [];
    const avisos = [];
    const c = horarioCrudo || {};

    if (h.activo) {
      if (Number(c.horaFin) < Number(c.horaInicio)) errores.push('La hora final no puede ser menor que la inicial.');
      if (!h.dias.length) errores.push('Elige al menos un día de la semana.');
      if (Number(c.horaInicio) < HORA_MIN || Number(c.horaFin) > HORA_MAX) {
        errores.push(`Solo se puede buscar entre las ${HORA_MIN}:00 y las ${HORA_MAX}:00.`);
      }
      if (!(Number(c.cadaHoras) >= 1 && Number(c.cadaHoras) <= 12)) errores.push('El intervalo debe estar entre 1 y 12 horas.');
    }

    const disponible = Math.max(0, ctx.restantes - ctx.reserva);
    const proy = proyeccion(h, ctx);
    if (h.activo && !errores.length) {
      if (proy.total > disponible) {
        errores.push(`Con este horario gastarías ${proy.total} búsquedas hasta el ${ctx.renovacion} y solo puedes usar ${disponible} ` +
          `(te quedan ${ctx.restantes} y se reservan ${ctx.reserva}). Aumenta el intervalo o reduce búsquedas, horas o días.`);
      } else if (proy.total > disponible * 0.9) {
        avisos.push('Estás usando casi todas las búsquedas disponibles del mes.');
      }
    }
    return { errores, avisos, proy, disponible, horario: h };
  }

  /** El intervalo mas corto (en horas) que cabe en el presupuesto; null si ninguno */
  function sugerirIntervalo(horarioCrudo, ctx) {
    for (let cada = 1; cada <= 12; cada++) {
      const v = validar(Object.assign({}, horarioCrudo, { cadaHoras: cada }), ctx);
      if (!v.errores.length) return cada;
    }
    return null;
  }

  // ------------------------------------------------------------ decision en cada despertar

  /**
   * Decide si hay que buscar ahora y cuantas busquedas gastar.
   * entrada: { horario, ahora, ultimaBusqueda (ISO|null), restantes, renovacion, reserva, nCompleta, dia, forzar }
   * dia: estado del dia { fecha, restantesInicio, gastadas } (se devuelve actualizado)
   */
  function decidir(e) {
    const h = normalizarHorario(e.horario);
    const ahora = e.ahora;
    let dia = e.dia && e.dia.fecha === ahora.fecha ? Object.assign({}, e.dia) : null;
    if (!dia) dia = { fecha: ahora.fecha, restantesInicio: e.restantes, gastadas: 0 };

    const resp = (buscar, n, motivo) => ({ buscar, n: n || 0, motivo, dia, horario: h });

    if (!e.forzar) {
      if (!h.activo) return resp(false, 0, 'Buscador en pausa (horario desactivado).');
      if (!h.dias.includes(ahora.dow)) return resp(false, 0, 'Hoy no es un día activo.');
      if (ahora.hora < h.horaInicio || ahora.hora > h.horaFin) return resp(false, 0, 'Fuera de la franja horaria.');
      if (e.ultimaBusqueda) {
        const min = (Date.now() - new Date(e.ultimaBusqueda).getTime()) / 60000;
        if (min < h.cadaHoras * 60 - 15) return resp(false, 0, `Todavía no toca (última búsqueda hace ${Math.round(min)} min).`);
      }
    }

    // presupuesto del dia: lo que queda (sin la reserva) repartido entre los dias que faltan
    const diasQueFaltan = Math.max(1, listaDias(ahora.fecha, e.renovacion).length);
    const utilizable = Math.max(0, dia.restantesInicio - e.reserva);
    const presupuestoHoy = diasQueFaltan <= 1 ? utilizable : Math.floor(utilizable / diasQueFaltan);
    const libres = presupuestoHoy - dia.gastadas;
    // ademas, nunca pasar de lo que realmente queda menos la reserva
    const tope = Math.min(libres, e.restantes - e.reserva);

    if (tope < 1) return resp(false, 0, `Presupuesto de hoy agotado (${dia.gastadas} de ${presupuestoHoy}); se protege el cupo hasta el ${e.renovacion}.`);

    const esPrimera = dia.gastadas === 0;
    const n = Math.min(costeCorrida(h, e.nCompleta, esPrimera), tope);
    return resp(true, n, `Buscar ahora con ${n} búsqueda(s). Presupuesto de hoy: ${presupuestoHoy}.`);
  }

  return {
    TZ, HORA_MIN, HORA_MAX, HORARIO_POR_DEFECTO,
    ahoraEC, dowDe, sumarDias, listaDias,
    normalizarHorario, horasDeCorrida, costeCorrida, costeDia, proyeccion, validar, sugerirIntervalo, decidir,
  };
});
