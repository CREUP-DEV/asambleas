# Glosario: un término por concepto

Cómo se llama cada concepto en el código, en la API, en lo que se guarda y
en los textos (ARQ-38). Sirve para buscar: quien busca un término encuentra
todas sus formas en una fila.

Reglas:

- **Lo guardado no se renombra.** Los valores de la base, de los payloads de
  los eventos y de las acciones de auditoría se quedan como se escribieron:
  renombrarlos exige migrar datos y deja el historial partido. La columna
  «Guardado» es la que manda al leerlos.
- **Lo interno se renombra al tocar cada zona**, sin migración: funciones,
  tipos y variables pasan al término del código cuando se cambie ese
  fichero, no en una pasada aparte.
- Un valor nuevo de un payload se escribe con el término guardado de su
  fila (`by: "moderator"`, no `by: "mesa"`), o lo leerá mal quien ya
  traduce el antiguo (`positionRecordedBy`, `news.ts`).
- Los textos siguen las reglas de AGENTS.md («Language, i18n And
  Accessibility»): los órganos con el nombre que usa la web de CREUP en
  cada idioma y «la Secretaría» con su artículo en las frases en español.

| Concepto                     | Código                                                                                                                                | API                                                                                                                                                                                              | Guardado                                                                                                                         | es                                                         | en                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------- |
| Quien presenta un documento  | `presenter` (principal y `coPresenter`)                                                                                               | `proponent`, `coProponents`, `proponentMemberId`, `coProponentMemberIds` en los DTO y cuerpos ya publicados; `presenter` en los nuevos (`StatsDocumentDto.presenter`, `recordedBy: "presenter"`) | `documents.proponent_member_id`, `document_proponents`; `by: "proponent"` en los payloads                                        | «Proponente» como etiqueta; «quien presenta» en las frases | «Presenter»                       |
| Quien presenta una enmienda  | `author` (principal y coautores)                                                                                                      | `authors` (el principal primero)                                                                                                                                                                 | `amendment_authors`; rol de aceptación `author`                                                                                  | «Autor» como etiqueta                                      | «Author»                          |
| La Mesa de Moderación        | `mesa` (nombre propio, como Secretaría y Presidencia); `moderate` solo para el permiso                                                | `mesa` (`recordedBy: "mesa"`, `PositionRecorder`)                                                                                                                                                | `by: "moderator"` en los payloads; zona de Sala `presiding` (su grupo de asientos es `kind: "mesa"`); permiso `session:moderate` | «la Mesa»                                                  | «Mesa»                            |
| La Secretaría                | `secretaria`                                                                                                                          | `secretaria`                                                                                                                                                                                     | `secretaria` (`made_as`, `PositionRecorder`)                                                                                     | «la Secretaría»                                            | «Secretariat»                     |
| Anular una votación          | `void` (`voidItemVote`, `voidFinalVote`)                                                                                              | `DELETE .../votes/[vote]` (`voidedAt`); la final, `DELETE .../documents/[document]/final-vote`                                                                                                   | `vote_voided`; `final_vote_annulled` (guardado con el verbo antiguo)                                                             | «anular»                                                   | «annul»                           |
| Corrección de forma          | `formCorrection`                                                                                                                      | `form-corrections/*`                                                                                                                                                                             | `document_form_corrections`; permiso `document:correct_form`; estado `void` = «Sin efecto»                                       | «corrección de forma»                                      | «formal correction»               |
| Devolver para corregir       | `returnForCorrection` en lo nuevo (hoy `requestDocumentCorrection`, `requestAmendmentCorrection`, `isAmendmentReturnedForCorrection`) | `POST .../correction` (documento o enmienda)                                                                                                                                                     | `*_correction_requested`                                                                                                         | «devolver para corregir»                                   | «send back for correction»        |
| Corregir un recuento         | `updateHeadcount`                                                                                                                     | `PUT .../headcounts/[headcount]`                                                                                                                                                                 | `headcount_corrected`, `headcount_revisions`                                                                                     | «corregir el recuento»                                     | «correct the headcount»           |
| Corregir el acta de acuerdos | (su regeneración)                                                                                                                     | la regeneración del acta                                                                                                                                                                         | `agreements_record_corrected`                                                                                                    | «corregir el acta de acuerdos»                             | «correct the record of decisions» |
| Deshacer la validación       | `unvalidate`                                                                                                                          | `POST .../unvalidate`                                                                                                                                                                            | `amendment_validation_undone`                                                                                                    | «deshacer la validación»                                   | «undo the validation»             |
| Cargos de la CEA             | cargo (`executive` en `MemberKind`)                                                                                                   | `executive`                                                                                                                                                                                      | `executive`                                                                                                                      | «cargo», nunca «área»                                      | «office» («CEA offices»)          |

Nota: «correction» tiene cuatro sentidos en el código (las cuatro filas de
corrección de arriba). En un nombre nuevo, `correction` a secas es solo la
corrección de forma; los otros llevan su sujeto o su verbo
(`returnForCorrection`, `headcountCorrection`,
`agreementsRecordCorrection`).

Renombrado el 2026-12-16, sin migración: `annulFinalVote`,
`finalVoteAnnulSchema` y `FinalVoteAnnulBody` son `voidFinalVote`,
`finalVoteVoidSchema` y `FinalVoteVoidBody`, y `withCoProponentIds` es
`withCoPresenterIds`. Pendiente, al tocar cada zona: `loadCoProponentIds` a
`loadCoPresenterIds` y el método `annulFinalVote` de la consola
(`useConsoleVotes`) a `voidFinalVote`. La clave `session.errors.annulFinalVote`
y el evento `final_vote_annulled` se quedan.
