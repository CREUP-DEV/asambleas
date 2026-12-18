# Documentación

Qué hay en `docs/` y en qué orden leerlo. Sirve para trabajar en esta
plataforma y también como base para construir una parecida para otra
organización: los documentos describen el dominio y las decisiones, y el
código es la referencia de cómo se hizo.

## Por dónde empezar

1. [`proceso-asambleas.md`](proceso-asambleas.md): cómo funcionan hoy las
   asambleas de CREUP (documentos, plazos, enmiendas, transaccionales,
   votaciones). Es el origen de los requisitos (`R-…`), con la normativa y
   los casos reales que los justifican. Léelo primero si vienes de otra
   organización: lo que cambie en tu proceso cambia el diseño.
2. [`design.md`](design.md): el modelo de la plataforma y por qué es así
   (miembros, documentos, enmiendas como operaciones sobre un texto
   congelado, sesión en directo, recuentos, trazabilidad, permisos).
3. [`api.md`](api.md): cada endpoint, sus reglas y sus errores. Los tipos
   están en [`shared/types/api.ts`](../shared/types/api.ts).
4. [`../AGENTS.md`](../AGENTS.md): las reglas que manda cumplir el
   repositorio a quien lo edite, persona o agente: las convenciones, los
   helpers y las comprobaciones. Si algo choca con otro documento, gana
   `AGENTS.md`, junto con los documentos de cada función de la sección
   siguiente. Cómo lee y refresca datos el cliente (reintentos, recargas
   tras un evento en directo, datos que se conservan si falla una lectura)
   está en su sección «API Rules».
5. [`glosario.md`](glosario.md): cómo se llama cada concepto en el código,
   en la API, en lo guardado y en los textos (quien presenta, la Mesa,
   anular, las correcciones…).

## Especificación de cada función

Las reglas de cada función, con las decisiones que las explican. Salieron de
`AGENTS.md` el 2026-12-16 sin reescribirlas y forman parte de la fuente de
verdad, como él: lo que cambia en una función se escribe en su documento.
Están en inglés, como `AGENTS.md`.

- [`members.md`](members.md): los miembros que presentan, la sincronización
  con la Intranet, el orden de las listas y quién ve los cargos de la CEA.
- [`assemblies-and-agenda.md`](assemblies-and-agenda.md): el estado de la
  asamblea, el calendario, los ajustes, los slugs y el orden del día.
- [`documents.md`](documents.md): formatos, tipos, quién presenta,
  borradores y publicación, PDF subidos, referencias, el acta de acuerdos,
  plazos y validación.
- [`amendments.md`](amendments.md): operaciones, estados, numeración,
  validación y admisión, posiciones, transaccionales, enmiendas de forma, el
  espacio de trabajo, solapes, orden de debate y decaimiento.
- [`live-and-session.md`](live-and-session.md): la sesión en la sala
  (recuentos, quórum y mayorías, votaciones, receso, la proyección, bloques,
  votaciones nominales, elecciones, correcciones de forma, conciliación,
  votación final, alternativas, turnos de palabra) y el directo (hub y SSE).
- [`control-sheet.md`](control-sheet.md): la hoja de control de la Mesa.
- [`seating.md`](seating.md): la sala (quién se sienta dónde).
- [`reading-and-notes.md`](reading-and-notes.md): marcas de leído,
  estadísticas y notas privadas.
- [`notifications.md`](notifications.md): los correos y los «Avisos».
- [`drive.md`](drive.md): la copia en Google Drive.
- [`data-retention.md`](data-retention.md): los trabajos diarios que borran
  datos personales e imágenes sin uso.
- [`auth-and-roles.md`](auth-and-roles.md): el acceso, la revocación y la
  sincronización de roles con la Intranet.
- [`pdf-export.md`](pdf-export.md): la exportación a PDF, el paquete de
  documentación, la plantilla de CREUP y la importación de Word.
- [`ui-and-accessibility.md`](ui-and-accessibility.md): el detalle de las
  reglas de idioma, accesibilidad y del marco de la aplicación que
  `AGENTS.md` resume.
- [`performance.md`](performance.md): la memoria al arrancar y lo que
  descarga el cliente.
- [`verification.md`](verification.md): los tests sobre base de datos y
  `pnpm verify`.

## Integraciones y funciones concretas

- [`intranet.md`](intranet.md): el contrato con la Intranet, que dice quién
  es cada cuenta, qué miembros hay y quién se inscribe. Otra organización
  puede servir el mismo contrato desde su propio sistema de socios.
- [`control-sheet-plan.md`](control-sheet-plan.md): el diseño de la hoja de
  control y lo que queda por hacer; las reglas vigentes están en
  [`control-sheet.md`](control-sheet.md).
- [`seating-plan.md`](seating-plan.md): el diseño de la vista de la sala y lo
  que queda por hacer; las reglas vigentes están en [`seating.md`](seating.md).

## Operación

- [`../README.md`](../README.md): desarrollo local.
- [`../DEPLOYMENT.md`](../DEPLOYMENT.md): despliegue, copias de seguridad y
  operación. Usa marcadores para lo que identifica el servidor.

## Lo que no está aquí

`docs/private/` existe solo en local (está en `.gitignore`): los valores
reales del servidor, la implementación interna de la Intranet y los informes
de trabajo (revisiones, auditorías, planes puntuales). Las reglas sobre qué va
ahí están en su propio `README.md`. Un documento público puede decir que algo
está en `docs/private/`, pero nunca copiar su contenido.
