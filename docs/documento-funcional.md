# Documento funcional — QE Operations Centre (CRM QE Tower)

| Campo | Valor |
|---|---|
| Nombre del producto | QE Operations Centre (repositorio «CRM QE Tower», aplicación Fly.io `qe-oc`) |
| Versión documentada | 2.12.0 (según `package.json`) |
| Fecha | 2026-12-04 |
| Tipo de documento | Especificación funcional |
| Fuente | Código fuente del repositorio (frontend `src/`, backend `server/`, despliegue `Dockerfile`, `fly.toml`, `.github/workflows/fly-deploy.yml`) |

## 1. Portada

### 1.1 Propósito

Este documento describe el comportamiento funcional de QE Operations Centre. Incluye módulos, campos, estados, reglas de negocio, indicadores, informes, integraciones y despliegue. El contenido sale **solo de lo verificado en el código** de la versión 2.6.0. El apartado 11 recoge los requisitos legales y de cumplimiento (RGPD, LOPDGDD, seguridad, cookies y accesibilidad), con el estado actual de cada uno. Las ambigüedades y discrepancias aparecen en el apartado 12.

### 1.2 Alcance

- **Incluido:** gestión comercial (iniciativas, cross-selling, oportunidades y acuerdos marco), proyectos de delivery y cartera NAQ, personas y formación, calendario, informes, datos maestros, notificaciones y comentarios, autenticación, API REST, persistencia y despliegue.
- **Excluido:** el CRM corporativo. Esta herramienta lo complementa y no lo sustituye. El pie de la aplicación lo indica: «Herramienta complementaria al CRM corporativo · Los importes reflejan oportunidades estimadas, no ingresos contratados.»

### 1.3 Principios rectores de diseño

Estos principios orientan cualquier evolución de la aplicación. Ante un conflicto entre requisitos, prevalecen en este orden:

| # | Principio | Implicación práctica |
|---|---|---|
| P1 | **Dato único y trazable** | Cada dato tiene un único origen (maestros, catálogo, talento). Todo cambio queda registrado con autor y fecha (ver RNF-07 a RNF-09). |
| P2 | **Complemento, no sustituto** | La herramienta no replica el CRM corporativo, SAP ni SharePoint. Enlaza con ellos y solo guarda lo que el equipo QE necesita gestionar. |
| P3 | **Mínimo privilegio** | Cada perfil ve y edita solo lo que necesita. Los datos de desempeño de personas son los más protegidos (ver 3.4). |
| P4 | **Fricción mínima** | Las acciones frecuentes (mover una oportunidad, registrar una acción, actualizar el avance de un curso) se resuelven en uno o dos clics, sin salir de la vista. |
| P5 | **Medible** | Cada módulo expone indicadores que se pueden filtrar, consultar al detalle y exportar (Excel y PDF). |
| P6 | **Calidad verificable** | Como herramienta de un equipo de Quality Engineering, los flujos críticos tienen pruebas automatizadas obligatorias (ver 10.3). |

---

## 2. Resumen ejecutivo, objetivos de negocio y glosario

### 2.1 Resumen ejecutivo

QE Operations Centre es una aplicación web de una sola página (React 19 + Vite). La sirve un único proceso Node.js con base de datos SQLite embebida. Centraliza la operación del área de Quality Engineering:

- **Comercial:** iniciativas de desarrollo de negocio, que pueden convertirse en oportunidades. Las oportunidades avanzan en un tablero Kanban de seis etapas hasta un resultado (Ganada, Perdida o Descartada). Los acuerdos marco se registran aparte.
- **Delivery:** proyectos por cliente con hitos y acciones, y la cartera de aplicaciones con nivel NAQ.
- **Personas:** talentos, competencias, asignaciones con control de dedicación, evaluación de desempeño, plan de formación, certificaciones y estrategia anual de formación.
- **Seguimiento:** notas y acciones con fecha, hitos, comentarios con menciones, notificaciones, historial de cambios y un calendario unificado.
- **Informes:** KPIs en vivo, evolución mensual, informes mensuales congelados (snapshots) e informes por categoría.

### 2.2 Objetivos de negocio

| # | Objetivo | Cómo lo soporta la aplicación |
|---|---|---|
| O1 | Visibilidad del pipeline comercial de QE | Kanban, KPIs de pipeline abierto, ponderado e importe ganado |
| O2 | Trazabilidad desde la iniciativa hasta la oportunidad | Conversión de iniciativa en oportunidad, con vínculo y origen «Iniciativa interna» |
| O3 | Seguimiento operativo diario | Fecha de próxima acción derivada, calendario, notificaciones y menciones |
| O4 | Gestión de capacidad del equipo | Asignaciones con tope del 100 % y disponibilidad |
| O5 | Desarrollo del talento | Competencias, plan de formación, certificaciones y estrategia anual |
| O6 | Reporte mensual estable | Snapshots mensuales inmutables y evolución anual |

### 2.3 Glosario

| Término | Definición |
|---|---|
| QE | Quality Engineering |
| Iniciativa | Acción de desarrollo de negocio previa a una oportunidad. ID `IN-######` |
| Oportunidad | Posible venta con importe estimado. ID `OP-######` |
| Acuerdo Marco | Contrato marco con cliente. ID `AM-######` |
| Cross-selling | Iniciativa con categoría «Cross-selling». Tiene vista propia |
| LoB | Line of Business. Dato maestro |
| Tower | Unidad organizativa con responsable. Dato maestro |
| ICRM | Identificador de la oportunidad en el CRM corporativo (`registryId`) |
| PEP | Elemento PEP asociado a una oportunidad ganada |
| QA % | Participación del equipo QA en el importe de la oportunidad |
| Importe QE | Importe × QA % / 100 |
| Pipeline ponderado | Importe QE × Probabilidad / 100 |
| NAQ | Nivel de aseguramiento de calidad (Bajo, Medio o Alto) de una aplicación en la cartera «Asignar NAQ» |
| Ejercicio | Año fiscal al que pertenece el catálogo de servicios |
| Snapshot mensual | Informe de un mes cerrado, guardado una vez y nunca regenerado |
| Hito | Fecha relevante de una oportunidad o de un proyecto de delivery |
| Talento | Persona del equipo QE en el módulo Personas. No es un usuario del sistema |
| Usuario | Cuenta con acceso a la aplicación (email y contraseña) |

---

## 3. Usuarios, roles y permisos

### 3.1 Registro e inicio de sesión

| Aspecto | Comportamiento verificado |
|---|---|
| Registro | Requiere el código de invitación (`INVITE_CODE`). Si la variable está vacía, el registro está cerrado |
| Email | Obligatorio, formato válido, máximo 254 caracteres. Se guarda en minúsculas |
| Nombre | 1 a 80 caracteres |
| Contraseña | 8 a 200 caracteres, con hash scrypt |
| Primer usuario | Recibe el perfil Administrador (rol técnico `admin`) |
| Resto de usuarios registrados con código | Reciben el perfil Miembro (rol técnico `member`) |
| Usuarios creados por un administrador | Desde «Usuarios y perfiles», con perfil y contraseña inicial. Deben cambiarla en su primer acceso |
| Cuenta desactivada | No puede iniciar sesión: «La cuenta está desactivada. Contacta con un administrador.» (HTTP 403) |
| Error de login | «Email o contraseña incorrectos.» |
| Bloqueo por intentos | 5 fallos en 15 minutos por clave bloquean el acceso con HTTP 429 y el mensaje «Demasiados intentos fallidos. Vuelve a intentarlo en N segundos.» El contador es en memoria y propio de cada proceso |
| Versión visible | En la pantalla de acceso y en el pie de la barra lateral (`vN`) |

### 3.2 Sesión

| Aspecto | Comportamiento |
|---|---|
| Cookie | `crm_session`, firmada con HMAC (`SESSION_SECRET`) |
| Caducidad | Deslizante de 5 minutos. Se renueva con `POST /api/auth/activity` |
| Inactividad | El cliente cierra la sesión tras 5 minutos sin `pointerdown`, `keydown`, `touchstart`, `scroll` ni `mousemove` |
| Refresco de datos | Cada 20 s con la pestaña visible, y además al recuperar el foco o la visibilidad |
| Protección CSRF | Las peticiones que modifican datos exigen el mismo origen (`assertSameOrigin`) |
| Cierre | Botón «Cerrar sesión» en la barra superior |
| Desactivación o restablecimiento | Desactivar una cuenta o restablecer su contraseña cierra de inmediato todas sus sesiones |
| Cambio de contraseña pendiente | Mientras la cuenta tenga una contraseña temporal, solo puede cambiarla o cerrar sesión. El resto de la API responde 403 |

### 3.3 Perfiles y permisos

Desde la versión 2.12.0 cada usuario tiene un **perfil de acceso** que define, por módulo, las acciones permitidas: **Ver**, **Crear/Editar**, **Eliminar** y **Exportar**. Crear/Editar, Eliminar y Exportar incluyen siempre Ver. Los perfiles se gestionan en «Usuarios y perfiles» (5.10).

| Perfil de sistema | Permisos | Protección |
|---|---|---|
| Administrador | Todos, en todos los módulos | No se puede eliminar, renombrar ni reducir. Debe existir siempre al menos un Administrador activo |
| Miembro | Todos, excepto el módulo «Usuarios y perfiles» | No se puede eliminar ni renombrar. Sus permisos sí se pueden ajustar |

**Módulos de permisos**

| Módulo | Secciones | Acciones disponibles |
|---|---|---|
| Oportunidades | Oportunidades (Kanban, Lista, Tabla) | Ver, Crear/Editar, Eliminar |
| Iniciativas | Iniciativas y Cross-selling | Ver, Crear/Editar, Eliminar |
| Acuerdos Marco | Acuerdos Marco | Ver, Crear/Editar, Eliminar |
| Proyectos | Proyectos y Asignar NAQ | Ver, Crear/Editar, Eliminar |
| Personas | Personas, Competencias, Catálogo de actividades, Asignaciones, Vacaciones | Ver, Crear/Editar, Eliminar |
| Evaluación de desempeño | Personas > Evaluación de desempeño | Ver, Crear/Editar, Eliminar |
| Formación | Personas > Formación | Ver, Crear/Editar, Eliminar, Exportar |
| Calendario | Calendario | Ver |
| Informes | Informes | Ver, Exportar |
| Datos Maestros | Clientes, LoB, Towers, Responsables, Servicios y ejercicios | Ver, Crear/Editar, Eliminar |
| Recursos | Recursos y documentos internos (`/resources/*`) | Ver |
| Usuarios y perfiles | Usuarios y perfiles | Ver, Crear/Editar, Eliminar |
| Configuración | Configuración | Ver |

**Reglas de autorización**

1. Se aplican en el **servidor**, en cada endpoint, con una única tabla de rutas. Sin permiso, la API responde **403** con un mensaje en español (por ejemplo, «No tienes permiso para consultar este módulo.»). Sin sesión sigue respondiendo 401.
2. Los permisos se leen en cada petición: un cambio de perfil o de permisos se aplica en la siguiente petición, sin cerrar la sesión. La interfaz lo refleja en el siguiente refresco (20 s).
3. La interfaz oculta las entradas de menú, pestañas y botones (Nuevo, Editar, Archivar, Eliminar, Exportar, arrastrar en Kanban) que el perfil no permite. Sin Crear/Editar, los formularios se abren en solo lectura. Abrir una sección sin permiso muestra «Acceso no autorizado».
4. Archivar, restaurar, reordenar y las Notas y acciones o hitos de un registro requieren Crear/Editar de su módulo. Convertir una iniciativa en oportunidad requiere Crear/Editar en ambos módulos.
5. Los comentarios requieren Ver del módulo del registro. Se mantiene que solo el autor edita o elimina sus comentarios, y cada usuario gestiona solo sus notificaciones.
6. Inicio, notificaciones, `/api/me`, el directorio de usuarios (asignación y menciones) y la lectura de los catálogos de Datos Maestros están disponibles para cualquier usuario autenticado, porque alimentan los desplegables del resto de módulos. Modificarlos exige el permiso de Datos Maestros.
7. El calendario solo incluye eventos de los módulos que el perfil puede ver.
8. «Exportar» se controla en la interfaz: los archivos se generan en el navegador a partir de datos que el perfil ya puede ver.

Los usuarios anónimos no acceden a la API, excepto `health`, `version`, `register` y `login`. Tampoco acceden a los recursos privados `/resources/*`.

### 3.4 Matriz de roles objetivo (RBAC)

> **Estado: implementado parcialmente (2.12.0).** Ya existen perfiles configurables con permisos Ver, Crear/Editar, Eliminar y Exportar por módulo, aplicados en el servidor (3.3). Con ellos se pueden crear perfiles como los propuestos aquí. Queda pendiente el **filtrado por alcance** (sus towers, su equipo, propia) y la auditoría de accesos de RS-09. Los nombres de perfil son una propuesta a validar con el responsable del área.

**Perfiles propuestos**

| Perfil | Quién lo usa | Alcance de visibilidad |
|---|---|---|
| Administrador | Responsable de la herramienta | Global, incluida la gestión de usuarios y la auditoría |
| Dirección QE | Responsable del área QE | Global en lectura. Edición en lo comercial, proyectos y personas |
| Gestor comercial | Bid managers y responsables de cuenta | Módulos comerciales y proyectos. Personas solo en lectura, sin desempeño |
| Responsable de equipo | Líderes de tower o de LoB | Sus towers y LoB asignadas. Desempeño solo de los talentos a su cargo |
| Miembro | Resto del equipo QE | Lectura de lo comercial y de proyectos. En Personas, solo su propia ficha, formación y desempeño |

**Permisos por módulo** (L = leer, E = crear y editar, B = eliminar o archivar, X = exportar, — = sin acceso)

| Módulo / dato | Administrador | Dirección QE | Gestor comercial | Responsable de equipo | Miembro |
|---|---|---|---|---|---|
| Iniciativas, Cross-selling, Oportunidades | L E B X | L E B X | L E B X | L X | L |
| Acuerdos Marco | L E B X | L E B X | L E X | L | L |
| Proyectos (delivery y NAQ) | L E B X | L E B X | L E X | L E (sus towers) X | L |
| Personas: ficha, competencias, asignaciones | L E B X | L E X | L | L E (su equipo) X | L (propia) |
| Personas: evaluación del desempeño | L E B X | L E X | — | L E (su equipo) | L (propia) |
| Personas: formación y certificaciones | L E B X | L E X | L | L E (su equipo) X | L E (propia: avance) |
| Informes comerciales y mensuales | L X | L X | L X | L X | L |
| Informes de Personas y Formación | L X | L X | — | L X (su equipo) | — |
| Datos maestros y catálogos | L E B | L E | L | L | L |
| Usuarios, roles y códigos de invitación | L E B | — | — | — | — |
| Auditoría de seguridad (RS-09) | L X | L | — | — | — |

**Reglas de la matriz**

1. La autorización se aplica en el **servidor**, en cada endpoint. Ocultar botones en la interfaz no basta.
2. El filtrado por alcance (sus towers, su equipo, propia) se aplica también a listados, informes y exportaciones, no solo a la ficha.
3. Un usuario sin perfil asignado tiene, por defecto, el perfil de menor privilegio (Miembro).
4. Los cambios de rol quedan en la auditoría de seguridad (RS-09) y se aplican en la siguiente petición, sin esperar a que caduque la sesión.
5. Se mantienen las reglas actuales: solo el autor edita o elimina sus comentarios y cada usuario gestiona solo sus notificaciones.

---

## 4. Mapa de navegación

### 4.1 Estructura

```mermaid
flowchart LR
  Login[Pantalla de acceso] --> App
  subgraph App[QE Operations Centre]
    direction TB
    subgraph G[Gestión]
      Inicio
      Iniciativas
      Oportunidades["Oportunidades (Kanban / Lista / Tabla)"]
      Cross[Cross-selling]
      Acuerdos[Acuerdos Marco]
      Proyectos --> P1[Proyectos]
      Proyectos --> P2[Asignar NAQ]
      Personas --> T1[Personas]
      Personas --> T2[Competencias por talento]
      Personas --> T3[Catálogo de actividades por niveles]
      Personas --> T4[Asignaciones]
      Personas --> T5[Formación]
      Personas --> T6[Evaluación de desempeño]
      Personas --> T7[Vacaciones]
      T5 --> F1[Catálogo de formación]
      T5 --> F2[Plan de formación]
      T5 --> F3[Certificaciones por talento]
      T5 --> F4[Estrategia de formación]
      Calendario
      Informes
    end
    DM[Datos Maestros] --> D1[Clientes]
    DM --> D2[LoB]
    DM --> D3[Towers]
    DM --> D4[Responsables]
    DM --> D5[Servicios]
    Recursos
    Usuarios[Usuarios y perfiles] --> U1[Usuarios]
    Usuarios --> U2[Perfiles]
    Config[Configuración]
  end
  Informes --> I1[Resumen actual]
  Informes --> I2[Evolución mensual]
  Informes --> I3[Informe mensual]
  Informes --> I4["Por categoría: Iniciativas, Oportunidades, Acuerdos Marco, Proyectos, Servicios, Personas, Formación (pestañas Certificaciones, Cursos y Certificaciones y cursos)"]
```

### 4.2 Barra lateral

| Grupo | Entradas | Contador (badge) |
|---|---|---|
| Gestión (plegable) | Inicio | — |
| | Iniciativas | Iniciativas activas (no archivadas ni completadas) |
| | Oportunidades | Oportunidades activas (no archivadas ni en etapa Resultado) |
| | Cross-selling | Iniciativas activas de categoría Cross-selling |
| | Acuerdos Marco | Acuerdos activos |
| | Proyectos | Proyectos de delivery en Planificado, En curso o En pausa |
| | Personas, Calendario, Informes | — |
| — | Datos Maestros | — |
| — | Recursos | — |
| — | Usuarios y perfiles (solo con ese permiso) | — |
| — | Configuración | — |

Cada entrada solo aparece si el perfil tiene Ver en su módulo (3.3). Inicio está siempre disponible.

### 4.3 Barra superior

- **Búsqueda global**, con el texto de ayuda «Buscar cliente, oportunidad, ICRM...».
- **Campana de notificaciones.** Muestra un contador de no leídas (más de 99 aparece como «99+»), la lista y el botón «Marcar todas como leídas».
- **Usuario.** Nombre, email y botón «Cerrar sesión».

### 4.4 Navegación e historial

- Cada navegación interna crea una entrada en el historial del navegador, con URL de tipo hash. Aparece un botón «Volver».
- Redirecciones heredadas:
  - `opportunities` lleva a Oportunidades, vista Tabla.
  - Las antiguas páginas de maestros llevan a la pestaña correspondiente de Datos Maestros.
- Ruta oculta `proposals` («Propuestas / Estimaciones»). Muestra una tabla estática vacía con la nota de que los datos se conservan como referencia.
- Los KPIs y los informes son clicables. Llevan al módulo correspondiente con filtros precargados, como `outcome=open`, `outcome=won`, «expired», «endingSoon» o cliente.

### 4.5 Recursos

La pantalla Recursos se divide en dos tarjetas: **Documentos internos** (se abren dentro de la aplicación) y **Enlaces externos** (se abren en una pestaña nueva). En pantallas anchas se muestran una al lado de la otra; en estrechas, una debajo de la otra. Cada grupo mantiene el orden de la tabla.

| Recurso | Tipo |
|---|---|
| SharePoint QA Sol&Tech | Enlace externo |
| QA-Aceleradores-Demos | Enlace externo |
| Normativa de calidad | Documento interno en iframe, con «Abrir en pestaña nueva» |
| Modelo de gobernanza de Quality Gates | Documento interno en iframe |
| Agentic Quality Engineering | Documento interno en iframe |

---

## 5. Módulos funcionales

### 5.1 Inicio

Saludo «Buen día, {nombre}» y botón «Ir a oportunidades».

**Controles de KPIs.** Se guardan por navegador:

| Control | Valores |
|---|---|
| Año | Año de creación del registro, o «Todos» |
| Tipo de delivery | Todos / LOB / Otra LOB / Propio |

**Tarjetas KPI.** Todas se filtran por año de creación y tipo de delivery, y todas son clicables. Son ocho tarjetas del mismo tamaño en dos filas de cuatro (dos columnas en pantallas estrechas); «Pipeline abierto» y «Pipeline ponderado» son tarjetas independientes. La primera fila muestra Clientes, Iniciativas activas, Oportunidades activas y Acuerdos Marco; la segunda, Pipeline abierto, Pipeline ponderado, Importe ganado € y Proyectos:

| KPI | Cálculo | Destino al pulsar |
|---|---|---|
| Clientes | Clientes distintos referenciados por oportunidades, iniciativas y acuerdos. Se fusionan los alias por id y por nombre normalizado | Datos Maestros › Clientes |
| Iniciativas activas | No completadas y no archivadas | Iniciativas |
| Oportunidades activas | No archivadas, fuera de Resultado y sin resultado. El «Desglose por tipo» separa Pliego, Oferta, Dotación de personal y Sin tipo. Se abre como panel flotante sobre la página, sin cambiar la altura de la tarjeta, y se cierra al pulsar fuera o con Escape | Oportunidades › Tabla |
| Acuerdos Marco | Acuerdos con estado activo | Acuerdos Marco |
| Pipeline abierto | Σ Importe × QA % / 100 de las oportunidades abiertas no archivadas. El detalle muestra «N Abiertas» | Oportunidades con `outcome=open` |
| Pipeline ponderado | Σ (Importe × QA % / 100) × Probabilidad / 100, solo con probabilidad informada. Si no hay ninguna, muestra «—» con «Sin probabilidad registrada» | Oportunidades con `outcome=open` |
| Importe ganado € | Σ Importe de las ganadas no archivadas. El detalle muestra «N Ganadas» | Oportunidades con `outcome=won` |
| Proyectos | Proyectos de delivery no «Cerrado» | Proyectos |

**Próximas acciones.** Lista situada bajo las tarjetas KPI. Reutiliza los eventos del Calendario (5.8), por lo que aplica sus mismas reglas de visibilidad. No depende de los controles de KPIs.

- **Qué incluye:** la «Fecha próxima acción» de iniciativas, oportunidades, acuerdos marco y proyectos, y las acciones pendientes con fecha de «Notas y acciones» de esos registros. Si una acción pendiente cae el mismo día que la fecha próxima acción de su registro, solo se muestra la acción.
- **Qué excluye:** registros archivados, iniciativas completadas, oportunidades cerradas (Resultado con resultado), acuerdos no activos, proyectos «Cerrado», acciones completadas y notas. Tampoco muestra hitos, «Fin de vigencia» de acuerdos, fin de asignaciones ni renovaciones de certificaciones: son fechas, no acciones, y siguen en el Calendario.
- **Horizonte y orden:** todas las acciones vencidas más las de los próximos 14 días. Se ordenan por fecha ascendente: primero las vencidas, después las de hoy y después las próximas. Se muestran como máximo 10 filas. El contador «N acciones» cuenta todas las del horizonte.
- **Columnas de cada fila:** fecha (d/m/aaaa) con el indicador de próxima acción de 6.9 («Vencida hace N días» en rojo; «Vence hoy» o «Vence en N días», en naranja hasta 9 días y en gris a partir de 10), tipo de registro (Iniciativa, Oportunidad, Acuerdo Marco o Proyecto), nombre del registro, texto de la acción si existe (en iniciativas sin acción de «Notas y acciones», el campo «Próxima acción»), y cliente y responsable si constan.
- **Navegación:** pulsar una fila abre el registro igual que desde el Calendario. Iniciativas, oportunidades y acuerdos abren su ficha sobre Inicio; los proyectos abren Proyectos › Proyectos con ese registro. El enlace «Ver todas en Calendario» abre el Calendario.
- **Estado vacío:** «No hay acciones pendientes en los próximos 14 días.»

### 5.2 Oportunidades

La página repite los KPIs de Inicio y añade la sección «Cartera comercial».

#### 5.2.1 Vistas y filtros

- **Vistas:** Kanban, Lista o Tabla. La elección se guarda.
- **Filtros de la barra:** Etapa, Tower, Responsable, «Filtros avanzados», «Limpiar filtros» y contador de resultados.
- **Filtros avanzados:**
  - Cliente / cuenta.
  - Tipo (incluye «Sin tipo»).
  - Servicio, LoB, Tower.
  - Responsable de propuestas.
  - Asignado a: Todos, Asignadas a mí, Sin asignar o un usuario concreto.
  - Importe mínimo y máximo; QA mínimo y máximo (%).
  - N.º externo, ICRM, Próximo hito, Etiquetas, Motivo de cierre.
  - Creado desde/hasta; Actualizado desde/hasta.
  - Resultado: Todos, Sin resultado (abiertas), Ganada, Perdida o Descartada.
  - Resolución desde/hasta.
  - Ámbito, Tipo de contrato, Tipo de servicio.
  - Reutilizable: Todas, Sí o No.

**Kanban**

- Columnas: Prospección, Contacto iniciado, Oportunidad identificada, Propuesta / Pliego, Seguimiento / Negociación y Resultado.
- Las tarjetas se mueven arrastrando. El cambio se aplica de inmediato y se revierte si falla.
- Cada columna muestra 3 tarjetas, con «+ Ver más (N)» y «− Ver menos».
- Menú de la tarjeta: Archivar y Eliminar.
- Contenido de la tarjeta:
  - ID, tipo y N.º.
  - Título y cliente.
  - Importe, tower y ponderado.
  - Fecha de próxima acción (con el indicador de próxima acción de 6.9) y fecha de vencimiento.
  - Resultado y PEP.
  - Asignado y responsable.

**Tabla**

- Columnas:
  - Identificación: ID interno, N.º externo, ICRM, Oportunidad, Cliente.
  - Estado: Etapa, Resultado, Tipo.
  - Personas: Tower, Responsable, Asignado a, Responsable de propuestas.
  - Importes y seguimiento: Importe, QA %, Próximo hito, Próxima acción (con el indicador de próxima acción de 6.9, salvo en la vista de archivadas), Motivo de cierre.
  - Fechas: Fecha límite de entrega, Fecha resolución, Fecha inicio, Fecha fin.
  - Clasificación: Ámbito, Tipo de contrato, Tipo de servicio, Scoring IA, Reutilizable, Valor añadido, VA Servicios.
- Acciones: Editar, Archivar y Eliminar.
- «Ver archivadas» muestra las archivadas, con la acción Restaurar.

#### 5.2.2 Campos («Nueva oportunidad» / «Editar oportunidad»)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| Nombre de la oportunidad | Texto | Sí | Máximo 160 |
| Tipo de oportunidad | Selección: Pliego / Oferta / Dotación de personal | Sí | — |
| Número de oportunidad | Texto | No | Máximo 160. Se llama «Número de ticket» si el tipo es Dotación de personal |
| ICRM | Texto | No | Máximo 120 |
| Cuenta | Cliente | Sí, salvo en Dotación de personal | Permite «+ Crear cuenta» |
| Etapa | Selección (6 etapas) | Sí | Ver 5.2.3 |
| Origen | Selección | No | Valores: Iniciativa interna, Cliente existente, Cross-selling, Prospección directa, Pliego/Licitación, Referencia interna, Solicitud directa del cliente, Otros |
| Iniciativa de origen | Iniciativa | Sí si Origen = Iniciativa interna | Solo se pueden elegir iniciativas no archivadas |
| Responsable | Dato maestro Responsables | Sí | Permite «+ Crear responsable» |
| Asignado a | Usuario del sistema | No | Notifica al asignado |
| Responsable de propuestas | Dato maestro Responsables | No | — |
| Resultado | Ganada / Perdida / Descartada | Sí en etapa Resultado | Solo visible en Resultado |
| Motivo de cierre | Texto | Sí si Perdida o Descartada | Máximo 160 |
| PEP | Texto | Ver 11 | Visible si el resultado es Ganada |
| Descripción / necesidad | Texto largo | No | Máximo 2000 |
| Fecha límite de entrega | Fecha | No | — |
| Fecha resolución | Fecha | Sí en etapa Resultado | — |
| Fecha inicio / Fecha fin | Fecha | No | La fecha fin no puede ser anterior a la de inicio |
| Fecha próximo hito | Solo lectura | — | El hito con fecha más próximo |
| Fecha de próxima acción | Fecha | No | Derivada y bloqueada mientras haya acciones pendientes con fecha |
| Tipo de Delivery | LOB / Otra LOB / Propio | No | — |
| Ámbito | Gran empresa / Mediana empresa | No | — |
| Tipo de contrato | Licitación / RFP / SDA / Contrato Basado de AM/SDA / Oferta Directa | No | — |
| Tipo de servicio | Proyecto cerrado / Servicio de acuerdo marco / Licencias / Infraestructura / Guardias / Subcontratación / Reventa de hardware | No | — |
| Scoring calificación IA | Número | No | Entre 1 y 10, hasta 2 decimales |
| Reutilizable + Motivo | Casilla + texto | Motivo obligatorio si se marca | Motivo de máximo 2000. Se vacía al desmarcar |
| Importe estimado | € sin IVA | Sí | ≥ 0 |
| Valor añadido | € | No | ≤ Importe |
| VA Servicios | € | No | ≤ Valor añadido |
| Participación del equipo QA (%) | Número | No | Entre 0 y 100, por defecto 0 |
| Probabilidad (%) | Entero | No | Entre 0 y 100. Muestra una vista previa del ponderado |
| LoB | Multiselección | No | Manual, no se deduce de las towers |
| Tower | Multiselección | Sí (≥ 1) | — |
| Servicios | Multiselección | No | Solo se pueden añadir servicios activos del ejercicio en curso. Se conservan los vínculos históricos |
| Enlaces | Lista | No | Hasta 20. Título de máximo 120 y URL http(s) de máximo 500. Se abren en pestaña nueva |

En edición se muestran además Historial, «Notas y acciones» (con Hitos) y Comentarios.

#### 5.2.3 Estados y transiciones

```mermaid
stateDiagram-v2
  [*] --> Prospeccion
  state "Etapas activas (movimiento libre entre ellas)" as Activas {
    Prospeccion: Prospección
    Contacto: Contacto iniciado
    Identificada: Oportunidad identificada
    Propuesta: Propuesta / Pliego
    Seguimiento: Seguimiento / Negociación
  }
  Activas --> Resultado: requiere resultado + Fecha resolución (+ motivo si no es Ganada)
  state Resultado {
    Ganada
    Perdida
    Descartada
  }
  Resultado --> Activas: al salir de Resultado se borra el resultado
```

```mermaid
stateDiagram-v2
  [*] --> Activa
  Activa --> Archivada: Archivar
  Archivada --> Activa: Restaurar
  Activa --> [*]: Eliminar (definitivo)
  Archivada --> [*]: Eliminar (definitivo)
```

#### 5.2.4 Reglas de negocio

1. Para entrar en Resultado hacen falta un resultado y una Fecha resolución. Perdida y Descartada exigen además Motivo de cierre.
2. El resultado solo puede existir en la etapa Resultado. Al cambiar a otra etapa se borra automáticamente.
3. Una oportunidad archivada no se puede editar. El sistema responde HTTP 409 «Restaura la oportunidad antes de editarla.»
4. Las reglas de tipo/cuenta y de origen/iniciativa solo se validan si esos campos cambian. Así se pueden editar registros antiguos.
5. Guardar sin cambios no genera ninguna actualización.
6. **Archivar** registra la fecha y el usuario, y oculta la oportunidad del tablero. Confirmación: «¿Archivar la oportunidad «X»? Se ocultará del tablero activo…».
7. **Eliminar** es definitivo. Borra acciones, comentarios, vínculos y notificaciones, y deja un evento «deleted» en el historial. Confirmación: «¿Eliminar definitivamente…? Esta acción no se puede deshacer.»
8. Si cambia «Asignado a» y el nuevo usuario no es quien edita, se le notifica.

### 5.3 Iniciativas

#### 5.3.1 Campos

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| Nombre de la iniciativa | Texto | Sí | Máximo 160 |
| Categoría | Selección | No | Valores: Prospección externa, Desarrollo de negocio en cliente existente, Desarrollo de negocio interno (Seidor/Towers), Cross-selling, Desarrollo de nuevos servicios QE, Alianzas/colaboraciones, Otros. En la UI el valor por defecto es Prospección externa |
| Cliente | Cliente | No | Permite «+ Crear cliente» |
| Prioridad | Alta / Media / Baja | No | Por defecto Media |
| Tipo de Delivery | LOB / Otra LOB / Propio | No | — |
| Etapa | Pendiente / En curso / En seguimiento / Completada | Sí | — |
| Estado operativo | Activa / Pausada / Descartada | No | — |
| Fecha de la próxima acción | Fecha | No | Derivada de las acciones pendientes con fecha, si existen |
| Asignado a | Usuario | No | Notifica al asignado |
| Descripción | Texto | No | Máximo 2000 |
| LoB, Towers, Servicios | Multiselección | No | Servicios: solo del ejercicio en curso para altas nuevas |
| Enlaces | Lista | No | Mismos límites que en oportunidades |

En edición se muestran también «Oportunidades generadas (N)», con etapa, responsable, fecha de resolución, resultado, si está archivada, importe y el botón «Desvincular». También se muestran Notas y acciones, Comentarios e Historial.

#### 5.3.2 Estados y transiciones

```mermaid
stateDiagram-v2
  [*] --> Pendiente
  Pendiente --> EnCurso
  EnCurso --> EnSeguimiento
  EnSeguimiento --> Completada
  Pendiente --> Completada: Crear oportunidad (conversión)
  EnCurso --> Completada: Crear oportunidad (conversión)
  EnSeguimiento --> Completada: Crear oportunidad (conversión)
  Completada --> Pendiente: edición manual
  EnCurso: En curso
  EnSeguimiento: En seguimiento
  note right of Pendiente
    La etapa se puede cambiar libremente desde el formulario o el Kanban.
    Estado operativo (Activa / Pausada / Descartada) es una dimensión independiente.
  end note
```

#### 5.3.3 Reglas y acciones

1. **Crear oportunidad.**
   - Primero se guarda la iniciativa.
   - Después se abre el formulario de oportunidad precargado con cliente, servicios activos del ejercicio, Origen «Iniciativa interna», la iniciativa de origen y el asignado. Origen e iniciativa quedan bloqueados.
   - Al guardar, `POST /api/initiatives/:id/convert` crea la oportunidad. En la misma transacción pasa la iniciativa a Completada y registra el evento «converted».
2. Una iniciativa archivada no se puede convertir ni editar.
3. Una iniciativa con oportunidades generadas no se puede eliminar (HTTP 409). Antes hay que desvincularlas.
4. **Activa** significa no archivada y no completada. Las Pausadas y Descartadas cuentan como activas.
5. **Urgencia.** Las tarjetas se colorean según la fecha de próxima acción: «Vence hoy», «Vencida hace N días», «Vence mañana» o «Vence en N días» (aviso a partir de 5 días o menos). El Kanban y la Lista mantienen este aviso; la tabla muestra el indicador de próxima acción de 6.9.
6. **Etapas heredadas.** Se reasignan así:

   | Etapa heredada | Etapa actual |
   |---|---|
   | prospecting | Pendiente |
   | analysis | En curso |
   | waiting / proposal | En seguimiento |
   | won | Completada |
   | lost | Pendiente |

#### 5.3.4 Vistas y filtros

- **Vistas:** Kanban de 4 columnas, Lista o Tabla. La elección se guarda.
- **Filtros:** Estado operativo (Todos los estados, Activa, Pausada o Descartada) y «Ver archivadas». Un contador muestra «N activas · M completadas».
- **Columnas de la tabla:** ID, Iniciativa, Categoría, Cliente, Etapa, Estado operativo, Prioridad, Fecha próxima acción (con el indicador de próxima acción de 6.9, salvo en la vista de archivadas), LoB, Towers, Servicios, Asignado a, Enlaces, Oportunidades generadas y Creada. En la vista de archivadas se añade «Archivada por».

### 5.4 Cross-selling

Es una vista de tabla de Iniciativas filtrada por la categoría «Cross-selling». Al pulsar «Nueva iniciativa», la categoría viene ya en Cross-selling. Los campos, las reglas y las acciones son los de 5.3.

### 5.5 Acuerdos Marco

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| Nombre del acuerdo | Texto | Sí | Máximo 160 |
| ID registro | Texto | No | Máximo 120 |
| Cliente | Cliente | No | — |
| Responsable | Dato maestro Responsables | No | — |
| Asignado a | Usuario | No | Notifica al asignado |
| Importe | € | No | Si se deja vacío vale 0 |
| Fin de vigencia | Fecha en la UI | No | En el servidor es texto de máximo 40 |
| Fecha próxima acción | Fecha | No | Derivada de las acciones pendientes con fecha |
| Tipo de Delivery | LOB / Otra LOB / Propio | No | — |
| Notas | Texto | No | Máximo 2000 |
| Enlaces | Lista | No | — |

- **Tabla:** ID (primeros 8 caracteres), Acuerdo, ID registro, Cliente, Importe, Fin de vigencia, Tipo de Delivery, Fecha próxima acción, Responsable, Asignado a, Enlaces y Estado (Vigente/Inactivo).
- **Acciones:** Detalles, Editar y Eliminar. Eliminar está siempre permitido.
- **Estado:** siempre se crea como `active` («Vigente») y no se puede cambiar (ver 11).
- **Filtros desde informes:** vencidos, próximos a vencer y por cliente.
- **Ficha:** incluye Notas y acciones, Comentarios e Historial.
- **Indicadores de fecha (tabla y Detalles):** «Fin de vigencia» muestra el indicador de vigencia de 6.9 («Vence en N días» en naranja a 90 días o menos, «Vencido hace N días» en rojo) y «Fecha próxima acción», el indicador de próxima acción. Ninguno se muestra en acuerdos inactivos o archivados, ni cuando el fin de vigencia es texto libre que no es una fecha ISO.

### 5.6 Proyectos

#### 5.6.1 Proyectos (delivery)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| Nombre | Texto | Sí | — |
| Cliente | Cliente | Sí | — |
| Tipo de delivery | LOB / Otra LOB / Propio | No | — |
| Estado | Planificado / En curso / En pausa / Cerrado | Sí | Por defecto Planificado |
| Tower | Tower | No | — |
| Responsable | Talento (Personas) | No | — |
| Oportunidad | Oportunidad | No | Se conserva el vínculo aunque la oportunidad ya no esté activa |
| Importe vendido / Coste real | € | No | 2 decimales, sin IVA |
| Fecha inicio / Fecha fin | Fecha | No | La fecha fin debe ser igual o posterior a la de inicio |
| Fecha próxima acción | Fecha | No | Aparece en el Calendario. Las acciones pendientes con fecha pueden actualizarla. En la tabla y en Detalles lleva el indicador de próxima acción de 6.9, salvo en proyectos «Cerrado» |
| Fecha próximo hito | Solo lectura | — | El hito guardado más próximo |
| Descripción | Texto | No | — |
| Servicios | Multiselección | No | Del ejercicio en curso |
| Enlaces | Lista | No | — |

En edición se añaden Notas y acciones (con Hitos) y Comentarios. La búsqueda se hace con «Buscar proyectos».

```mermaid
stateDiagram-v2
  [*] --> Planificado
  Planificado --> EnCurso
  EnCurso --> EnPausa
  EnPausa --> EnCurso
  EnCurso --> Cerrado
  Planificado --> Cerrado
  EnPausa --> Cerrado
  Cerrado --> EnCurso: reapertura manual
  EnCurso: En curso
  EnPausa: En pausa
  note right of Cerrado: Los proyectos cerrados no aparecen en el Calendario ni cuentan como activos
```

> El estado se elige libremente en un desplegable. El diagrama muestra el flujo habitual, pero el sistema no limita las transiciones.

#### 5.6.2 Asignar NAQ (cartera de aplicaciones)

| Campo | Valores / reglas |
|---|---|
| ID, Aplicación (obligatorio), Versión | Texto |
| Cliente | Cliente de Datos Maestros. Se guarda como texto |
| NAQ | Bajo / Medio / Alto |
| Tipo de proyecto | 15 tipologías del modelo de Quality Gates |
| Objetivo de delivery | Tradicional / Integrado / Continuo |
| Servicios | Del ejercicio en curso |
| Tipo de servicio QA | Full QA / QA Support / Automation / Auditor |
| Fase | Pressales / Win / Lost |
| Nivel de riesgo | Low / Medium / High / Critical |
| Automatización | Not Required / Planned / In Progress / Implemented |
| Estado | Planned / In Progress / On Hold / Completed / Cancelled |
| Alcance de pruebas | Lista de casillas: Functional, API, E2E, Regression, Performance, Security, Accessibility, IA |
| Responsable QA | Talento o nombre/correo libre |
| URL del proyecto / Texto del enlace | Solo http(s). Sin texto se muestra «Abrir proyecto» |
| Fecha de entrada QA, Fecha objetivo de release, Fecha de creación | Fechas |
| Adjuntos, Comentarios | Texto |

Los valores de las listas se muestran con etiquetas en español. Acciones disponibles: «Nuevo NAQ», editar, detalles y eliminar.

### 5.7 Personas

#### 5.7.1 Personas (talentos)

| Campo | Reglas |
|---|---|
| Nombre, Primer apellido | Obligatorios |
| Segundo apellido, Ubicación | Opcionales |
| Categoría | QA Tester / QA Engineer / QA Otros |
| Perfil | Multiselección: Funcional / No funcional / Automatización / IA |
| Nivel - Categoria | De L0 Trainee a L10 Managing Director |
| Rol | Lista de 28 roles |
| Towers, LoBs | Multiselección |
| Tower principal | Obligatoria si hay towers y debe ser una de ellas |

- **Nombre compuesto:** «Apellido, Apellido2, Nombre». Debe ser único.
- **Orden:** el orden manual se cambia arrastrando el asa ⠿ o con Alt + flecha arriba/abajo (`/api/talents/reorder`).
- **Disponibilidad:** 100 − suma de las asignaciones activas hoy.
- **Eliminación:** no se puede eliminar un talento con competencias, asignaciones, plan de formación, certificaciones, objetivos de desempeño o proyectos.
- **Detalle:** muestra Disponibilidad hoy y el número de competencias, asignaciones, filas del plan, certificaciones y objetivos.

#### 5.7.2 Catálogo de actividades por niveles

- **Campos:** Actividad (obligatoria, máximo 200), Competencia - Categoría y celdas L1 a L7.
- **Significado de las celdas:** ✅ requerido · ⚪ opcional · texto = rol específico · vacío = no aplica.
- **Eliminación:** una actividad usada en competencias no se puede eliminar.

#### 5.7.3 Competencias por talento

- **Campos:**
  - Persona y Actividad: obligatorias.
  - Competencia - Categoría: solo lectura, viene del catálogo.
  - Nivel actual: obligatorio. Valores: 1 Lo conoce / 2 Trabaja con apoyo / 3 Autónomo / 4 Es la referencia.
  - Nivel objetivo, Certificado y Comentario: opcionales.
  - Nivel: nivel de carrera L1 a L7, que debe estar configurado en la actividad.
- **Unicidad:** el par talento + actividad es único.

#### 5.7.4 Asignaciones

| Campo | Reglas |
|---|---|
| Talento | Obligatorio |
| Tower, LoB, Cliente | Opcionales |
| % asignación | Obligatorio, ≥ 0, admite decimales |
| Fecha inicio | Opcional. Vacía significa «desde siempre» |
| Fecha fin | Opcional. Igual o posterior a la de inicio. Aparece en el Calendario |
| Fecha de finalización | Se marca también con el botón «Finalizar asignacion» |

- **Regla de dedicación:** el pico de dedicación simultánea del talento en fechas coincidentes debe ser ≤ 100 %. Si lo supera, el sistema responde HTTP 422 «La asignación supera el 100 % de dedicación en fechas coincidentes.»
- **Columna «Pico simultáneo del talento»:** indica «supera el 100 %» cuando corresponde.
- **Finalizar / Reabrir:**
  - Confirmación: «¿Finalizar la asignación de X? El evento «Fin de asignación» se marcará como completado.»
  - Avisos: «Asignación finalizada.» y «Asignación reabierta.»

#### 5.7.5 Evaluación de desempeño

- **Campos:**
  - Talento.
  - Año: entre 2000 y 2100.
  - Objetivo: obligatorio, máximo 1000.
  - Estado.
  - Comentario del resultado: máximo 2000.
  - Fecha del resultado: automática.
  - Título del enlace, Enlace y Notas.
- **Alta:** se pueden crear hasta 50 objetivos de una vez.
- **Agrupación:** por talento y año. Columnas: Objetivos, Estado de los objetivos e Índice de cumplimiento.
- **Filtros:** Año y Talento.
- **Ficha:** incluye Notas y acciones.

```mermaid
stateDiagram-v2
  [*] --> Pendiente
  Pendiente --> Cumplido: se fija la Fecha del resultado
  Pendiente --> NoCumplido: se fija la Fecha del resultado
  Cumplido --> Pendiente
  NoCumplido --> Pendiente
  Cumplido --> NoCumplido
  NoCumplido --> Cumplido
  NoCumplido: No cumplido
```

**Índice de cumplimiento** = round(objetivos Cumplido / total de objetivos × 100). Color: rojo hasta 74, ámbar (amarillo anaranjado, claramente distinto del rojo) entre 75 y 99, verde en 100.

#### 5.7.6 Formación

**Catálogo de formación**

- **Campos:** Formación (obligatoria), Familia, Categoría ISTQB, Tipos, Proveedor, Nivel, Horas Estimadas, Precio aprox (€), Enlace y Descripción.
- **Vigencia:** Vigencia (meses) entre 0 y 600. «No expira» vacía la vigencia.
- **Eliminación:** no se puede eliminar si se usa en el plan o en certificaciones.

**Plan de formación**

- **Campos:**
  - QA (persona).
  - Curso/Certificado: del catálogo o en texto libre; uno de los dos es obligatorio. Los de texto libre se marcan «Fuera de catálogo».
  - Tarea y Familia.
  - Horas Estimadas y Horas dedicadas totales.
  - Avance (%): entre 0 y 1000; puede superar el 100 %. En la tabla se colorea:

    | Avance | Color |
    |---|---|
    | Mayor que 100 | Rojo y en negrita (más horas de las estimadas) |
    | Mayor que 0 y hasta 100 (incluidos los valores entre 0 y 1) | Verde |
    | 0 o vacío | Gris |

  - Estado: por defecto No iniciada, En curso o Completada.
  - Fechas: Inicio, Fin Prevista, Fin Real y Fecha de caducidad. La Fecha de caducidad lleva el indicador de vigencia de 6.9.
  - Evidencia y Próximo Paso.
- **Filtro de año:** por fecha de inicio, con «Sin fecha» y «Todos».
- **Filtro aplicado desde Informes:** al llegar desde una cifra de Informes > Formación, la tabla muestra solo las filas del plan de esa cifra (en todos los años) y el aviso «Filtro aplicado» con el número de filas. «Quitar filtro» vuelve a mostrar todas.

**Certificaciones por talento**

- **Campos:** Talento, Certificación del catálogo, Estado, Fecha de obtención, Fecha de renovación (aparece en el Calendario), Fecha de finalización y Notas.
  - Estado: Obtenida o Pendiente; por defecto Obtenida.
  - Fecha de finalización: marca la renovación como completada.
- **Unicidad:** el par talento + certificación es único.
- **Caducidad** = Fecha de obtención + Vigencia (meses). «Caducada» se calcula al vuelo y nunca se guarda.
- **Indicador de vigencia (6.9):** cada certificación usa una sola fecha de vencimiento: la Fecha de renovación si existe y no tiene Fecha de finalización; si no, la caducidad calculada («No expira» no caduca). En el listado aparece junto a «Fecha de renovación» (si no hay fecha de renovación, junto a «—», y el texto emergente indica la fecha de caducidad). En la matriz se añade al texto emergente de la celda. No se muestra en certificaciones con estado «Pendiente».
- **Vista matriz:** leyenda ✅ Obtenida, ⏳ Pendiente, ⚠ Caducada. Al pulsar una celda vacía se registra la certificación.
- **Categorías:** Foundation, Core Advanced, ISTQB Specialist, Extras y Otras.
- **Nivel actual:** el nivel ISTQB más alto de las certificaciones del talento con estado efectivo «Obtenida». Las pendientes y las caducadas no cuentan. Se aplica la misma regla en la matriz y en las exportaciones (Excel y PDF, tabla «Resumen por talento»).

  | Condición (precedencia de arriba abajo) | Nivel |
  |---|---|
  | Alguna certificación Advanced | Advanced |
  | Alguna certificación Specialist | Specialist |
  | Alguna certificación Foundation (por ejemplo, Foundation Level o Agile Tester) | Foundation |
  | Ninguna de las anteriores | — |

  - El nivel de cada certificación sale de la «Categoría ISTQB» del catálogo: Core Advanced = Advanced, ISTQB Specialist = Specialist y Foundation = Foundation.
  - Si la entrada del catálogo no tiene una de esas categorías, se usa su nombre, sin distinguir mayúsculas ni acentos, solo si es una certificación ISTQB (contiene «ISTQB», «CTAL» o «CTFL»): «Advanced» o «CTAL», después «Specialist» y después «Foundation» o «CTFL». Un nombre no ISTQB, como «Tmap Next foundation», no cuenta.
- **Filtro aplicado desde Informes:** al llegar desde una cifra de Informes > Formación, la matriz y el listado muestran solo las certificaciones de esa cifra, con el aviso «Filtro aplicado» y el botón «Quitar filtro». La exportación lo indica en los filtros como «Selección desde Informes».

- **Recomendación:** según el nivel, una de estas:
  - Obtener ISTQB Foundation.
  - Priorizar CTAL-TA / CTAL-TM / CTAL-TAE según rol.
  - Complementar con Cloud / IA / DevOps / Security.
  - Perfil referente / especialización por proyecto.
- **Exportar:** a PDF o Excel. Hojas «Resumen» y «Detalle», archivo `certificaciones-por-talento-AAAA-MM-DD`.

**Estrategia de formación** (una por año, único)

- **Contenido:**
  - Título.
  - Caso de negocio (concepto / detalle).
  - Plan de inversión: línea, prioridad, precio unitario y vouchers. Importe = precio × vouchers, más total.
  - Nota.
  - Objetivos por categoría: actual frente a objetivo, con brecha = actual − objetivo.
  - Ejes estratégicos y Conclusiones ejecutivas.
- **Cuadro de mando en vivo:**
  - Métricas clicables: Personas analizadas, Certificaciones obtenidas, Foundation / Core Advanced / ISTQB Specialist / extras obtenidas, Certificaciones pendientes, «Inversión estimada AAAA» y «Plan de formación AAAA».
  - Gráficos: obtenidas por categoría, distribución, actual vs objetivo, inversión propuesta.

#### 5.7.7 Vacaciones

- Panel con cabecera, texto explicativo y dos tarjetas con sus botones de acción, con márgenes interiores y adaptado a pantallas estrechas (las tarjetas se apilan y los botones ocupan todo el ancho):
  - «Lista de vacaciones»: botón principal que abre la consulta de ausencias.
  - «Calendario de equipo (reportes directos)»: pasos numerados, botón «Instalar userscript de SAP» y botón principal «Abrir calendario de equipo con reportes directos».
- Consulta de ausencias en SAP SuccessFactors con «Lista de vacaciones» (`/sf/timeoff`).
- Userscript opcional `/sap-team-absence.user.js` («Instalar userscript de SAP»). Abre el calendario de equipo con reportes directos.
- El userscript solo actúa en el tenant indicado y con un marcador en la URL. No lee credenciales.

### 5.8 Calendario

- **Vistas:** Mes, Semana y Agenda («Todos los eventos»).
- **Controles:** «Hoy», ‹ › para cambiar de periodo, «Mostrar completadas» y leyenda de tipos con casillas para activarlos o desactivarlos.
- **Celdas del mes:** muestran 3 eventos y «+N más», que abre la agenda del día.

| Tipo de evento | Origen |
|---|---|
| Iniciativa | Fecha próxima acción de iniciativas abiertas (no archivadas ni completadas), con urgencia |
| Oportunidad | Fecha próxima acción de oportunidades abiertas, más sus hitos («Hito: … — …») |
| Acuerdo Marco | Fecha próxima acción y Fin de vigencia de acuerdos activos |
| Acción | Acciones con fecha («Acción: texto — registro»), solo si su registro es visible |
| Proyecto | Fecha próxima acción e hitos con fecha de proyectos no cerrados |
| Fin de asignación | Fecha fin de asignaciones («Fin de asignación: talento en cliente/tower/LoB») |
| Certificación | Fecha de renovación. Botón «Finalizar» o «Reabrir», que fija o vacía la Fecha de finalización |

- **Vencidos:** un evento con fecha pasada y no completado se marca con contorno rojo.
- **Duplicados:** si una acción coincide en día con la próxima acción de su registro, solo se muestra la acción.
- **Navegación:** al pulsar un evento se abre el registro de origen.

### 5.9 Informes

Ver el apartado 7 para fórmulas. Las pestañas son:

| Pestaña | Contenido |
|---|---|
| Resumen actual | Métricas (Oportunidades abiertas, ganadas, perdidas, descartadas, En propuesta, Pipeline abierto, Iniciativas activas, Acuerdos Marco activos) y gráficos «Oportunidades por tipo» y «Oportunidades por Tower» |
| Evolución mensual | Tabla por mes de un año (con selector de mes): Iniciativas trabajadas, Oportunidades generadas, Pipeline abierto generado y resultados por tipo de resultado |
| Informe mensual | Selector «Periodo del informe mensual» con secciones Iniciativas, Oportunidades generadas, Resultados del mes, Pipeline abierto al cierre del mes y Acuerdos Marco. Los meses cerrados son snapshots; el mes en curso se calcula en vivo |
| Iniciativas, Oportunidades, Acuerdos Marco, Proyectos, Servicios, Personas, Formación | Informes por categoría (7.3). Formación tiene tres pestañas: Certificaciones, Cursos (cursos internos) y Certificaciones y cursos |

- **Exportar:** cada pestaña tiene un botón «Exportar» con las opciones Excel y PDF. Sustituye al antiguo «Imprimir / PDF». El archivo incluye las cifras, los gráficos (como tablas), las tablas y los filtros seleccionados de la pestaña activa. Se llama `informe-<pestaña>-AAAA-MM-DD`. El PDF usa el diseño común descrito en 6.8. La pestaña Formación usa su propio «Exportar» (7.3).
- **Errores de un informe:** si una pestaña o un periodo del informe mensual no se puede mostrar, aparece un aviso en su lugar. El resto de la aplicación sigue disponible.
- **Snapshots antiguos:** un informe mensual guardado con un formato anterior (bloques que faltan, importes vacíos) se muestra con lo que contiene. Lo que falta aparece vacío o a 0.
- **Permisos:** las pestañas por categoría solo aparecen si el perfil puede ver el módulo correspondiente; Servicios requiere Oportunidades o Proyectos. «Exportar» requiere el permiso Exportar de Informes.

### 5.10 Usuarios y perfiles

Entrada de menú situada justo antes de Configuración, visible solo con el permiso Ver del módulo «Usuarios y perfiles». Tiene dos pestañas.

**Usuarios**

- **Tabla:** Nombre, Email, Perfil, Estado (Activo / Inactivo, con aviso «Cambio de contraseña pendiente») y Último acceso. Acciones: Editar, Restablecer contraseña y Activar / Desactivar.
- **«+ Nuevo usuario»:** Nombre, Email, Perfil y Contraseña inicial (mínimo 8 caracteres). El usuario debe cambiarla en su primer acceso.
- **Restablecer contraseña:** fija una contraseña temporal, cierra las sesiones del usuario y le obliga a cambiarla al entrar.
- **Desactivar:** pide confirmación, impide el inicio de sesión y cierra sus sesiones de inmediato. Reactivar devuelve el acceso con la misma contraseña.

**Perfiles**

- **Tabla:** Nombre, Descripción, N.º usuarios y Sistema. Acciones: Editar (o Ver) y Eliminar.
- **«+ Nuevo perfil» / Editar:** Nombre (único, sin distinguir mayúsculas), Descripción y matriz de permisos con una fila por módulo y las columnas Ver, Crear/Editar, Eliminar y Exportar. Las acciones que no aplican al módulo no tienen casilla. Marcar cualquier acción marca Ver; desmarcar Ver vacía la fila.
- El perfil Administrador se muestra en solo lectura.

**Reglas de bloqueo (servidor)**

| Regla | Mensaje o efecto |
|---|---|
| El perfil Administrador no se puede eliminar, renombrar ni reducir | 409 «perfil de sistema protegido» |
| Debe quedar al menos un Administrador activo | No se puede desactivar ni cambiar de perfil al último |
| Nadie puede desactivarse a sí mismo ni quitarse el acceso a «Usuarios y perfiles» | 409 |
| Un perfil con usuarios asignados no se puede eliminar | 409 que indica cuántos usuarios tiene |
| Los perfiles de sistema (Administrador y Miembro) no se pueden eliminar ni renombrar | 409 |
| Solo un Administrador puede asignar o retirar el perfil Administrador, gestionar o restablecer a otro Administrador, o modificar ese perfil | 403 |
| La propia contraseña no se restablece desde aquí | Se usa «Cambiar contraseña» en Configuración |

**Cambiar contraseña (Configuración)**

- Pide la contraseña actual, la nueva (mínimo 8 caracteres, distinta de la actual) y su confirmación. Los intentos fallidos se limitan como el inicio de sesión.
- Al cambiarla se cierran las demás sesiones del usuario; la actual sigue abierta.
- La misma pantalla, a pantalla completa, aparece tras crear la cuenta o restablecer la contraseña, y no deja usar la aplicación hasta completarla.

**Auditoría:** las altas, cambios, activaciones, desactivaciones, restablecimientos y cambios de contraseña de usuarios, y las altas, cambios (con los permisos añadidos y retirados) y bajas de perfiles quedan en el historial de eventos (`entity_events`), sin contraseñas ni hashes.

**Migración (2.12.0):** al arrancar, la base de datos crea los perfiles Administrador y Miembro, asigna Administrador a los usuarios con rol `admin` y Miembro al resto. Si no hubiera ningún Administrador activo, se promueve al usuario activo más antiguo. La migración es aditiva e idempotente.

---

## 6. Funcionalidades transversales

### 6.1 Notas y acciones

- **Registros que las admiten:** oportunidad, iniciativa, acuerdo, proyecto de delivery y objetivo de desempeño.
- **Tipos:**
  - **Acción:** texto de máximo 500, Fecha opcional, Estado (Pendiente o Completada) e Hito opcional.
  - **Nota:** solo se edita el texto.
- **Agrupación:** «Pendientes», «Completadas» y «Notas», con los mensajes vacíos «No hay acciones pendientes.», etc.
- **Comentarios en acciones:** máximo 500, con el botón «Comentar».
- **Hitos:** solo en oportunidades y proyectos de delivery. Nombre de máximo 200 y fecha. Al borrar un hito se desvinculan sus acciones.
- **Fecha de próxima acción del registro** = la acción pendiente con fecha más temprana (las vencidas primero). Se vacía cuando no quedan.
- **Historial:** todo cambio queda registrado.

### 6.2 Comentarios y menciones

- **Registros que los admiten:** oportunidad, iniciativa, acuerdo y proyecto de delivery.
- **Límites:** máximo 4000 caracteres. Sin guardar el registro aparece «Guarda el registro para comentar.»
- **Menciones:** token `@[Nombre](idUsuario)`, con autocompletado. Notifican a cada mencionado salvo al autor. Al editar solo notifican las menciones nuevas.
- **Permisos:** solo el autor edita o elimina. Los comentarios editados muestran «(editado)».
- **Seguridad:** el texto se muestra como nodos, nunca como HTML.

### 6.3 Notificaciones

| Tipo | Disparador | Mensaje |
|---|---|---|
| Asignación | Asignar un usuario distinto a uno mismo en oportunidad, iniciativa o acuerdo | «{Actor} te ha asignado la Oportunidad {ID}: {Título}» (variantes: la Iniciativa, el Acuerdo Marco) |
| Mención | @mención en un comentario | «{Actor} te mencionó en la Oportunidad {ID}: {Título}» (también el Proyecto) |

- **Lista:** las 50 últimas, con contador de no leídas.
- **Hora:** «Hace un momento», «Hace N min», «Hace N h», «Hace N días» y, a partir de 7 días, dd/mm/aaaa.
- **Lectura:** marcar una, o «Marcar todas como leídas».
- **Al pulsar:** se abre el registro. Si es una mención, se desplaza a Comentarios.

### 6.4 Historial

- Cada cambio guarda un evento (`entity_events`) con quién, cuándo, la acción y los campos cambiados. Se muestran los 100 últimos por registro.
- Las oportunidades tienen además `card_events` (límite 50 por defecto, máximo 200).

### 6.5 Tablas de datos

- Las tablas permiten ordenar, buscar con texto libre y abrir la ficha al pulsar una fila.
- Ofrecen las acciones Detalles, Editar y Eliminar.
- **Columna «Acciones»:** en todas las tablas los botones se muestran en línea, uno al lado del otro, sin saltos de línea ni solapamientos. La columna se ajusta al ancho de sus botones.
- **Exportar:** las tablas que lo ofrecen (Certificaciones por talento y los Informes) usan un botón «Exportar» con Excel y PDF. No hay opción de imprimir.
- Antes de eliminar, `GET /api/<recurso>/<id>/links` informa de los vínculos que bloquean la eliminación.

### 6.6 Preferencias por navegador

Se guardan en el navegador: la vista elegida (Kanban/Lista/Tabla), los filtros de KPIs de Inicio y el estado plegado de la barra lateral.

### 6.7 Enlaces de trabajo

- Hasta 20 por registro.
- Título de máximo 120 y URL http(s) de máximo 500.
- Se abren en pestaña nueva con `noopener`.

### 6.8 Diseño de las exportaciones PDF

Todas las exportaciones a PDF (Informes, Informes > Formación y Certificaciones por talento) comparten el mismo diseño, generado en el navegador sin dependencias externas (A4 horizontal, Helvetica):

- **Cabecera** en una banda azul marino en todas las páginas: «QE OPERATIONS CENTRE», el título del informe y, a la derecha, la fecha de generación («Generado el AAAA-MM-DD HH:MM»).
- **Cifras** como fichas (hasta seis por fila) con la etiqueta y el valor destacado.
- **Filtros aplicados** en un recuadro; sin filtros indica «Sin filtros: se incluyen todos los registros.».
- **Tablas** con título, fila de cabecera azul marino que se repite en cada página (el título continúa como «(continuación)»), filas alternas sombreadas y números alineados a la derecha. Una tabla vacía muestra «Sin registros.».
- **Pie** en todas las páginas: «Confidencial – uso interno», el nombre de la aplicación con el título y «Página X de Y».
- Los colores siguen los de la aplicación (azul marino, azul y grises de la hoja de estilos).

---

### 6.9 Indicadores de vencimiento junto a las fechas

Un mismo componente muestra junto a la fecha una etiqueta con los días que faltan, contados en días naturales del calendario local. Es solo visual: la ordenación de las tablas y las exportaciones siguen usando la fecha original. El texto emergente y la lectura por lector de pantalla incluyen la fecha exacta. Solo cuentan las fechas ISO válidas (AAAA-MM-DD); un valor vacío o en texto libre no muestra etiqueta.

| Perfil | Fechas | Cuándo se muestra | Textos | Colores |
|---|---|---|---|---|
| Vigencia | «Fin de vigencia» de Acuerdos Marco; fecha de renovación o caducidad de las certificaciones por talento; «Fecha de caducidad» del plan de formación | Solo si faltan 90 días o menos, o si ya ha vencido | «Vence en N días», «Vence en 1 día», «Vence hoy», «Vencido hace N días», «Vencido hace 1 día» | Naranja de 90 días hasta el mismo día (incluido); rojo cuando ya ha vencido |
| Próxima acción | «Fecha próxima acción» de iniciativas, oportunidades, acuerdos marco y proyectos | Siempre que haya fecha, sin límite superior | «Vence en N días», «Vence en 1 día», «Vence hoy», «Vencida hace N días», «Vencida hace 1 día» | Rojo si está vencida; naranja de 0 a 9 días; gris a partir de 10 días |

- **Exclusiones:** no se muestra en acuerdos inactivos o archivados ni en certificaciones «Pendiente». Para la próxima acción tampoco en registros archivados, iniciativas completadas, oportunidades cerradas ni proyectos «Cerrado» (las mismas reglas que el Calendario y «Próximas acciones» de Inicio).
- **Dónde aparece la próxima acción:** tablas de Iniciativas (y Cross-selling), Oportunidades, Acuerdos Marco y Proyectos; Detalles de acuerdos y de proyectos; tarjetas Kanban de oportunidades; y lista «Próximas acciones» de Inicio. El Kanban y la Lista de iniciativas conservan su aviso de urgencia propio (5.3.3).
- **Fuera de alcance:** fechas fin de proyectos y del plan, hitos, Calendario e informes (ya muestran los días o son instantáneas mensuales).

## 7. Informes y fórmulas

### 7.1 Fórmulas base

| Métrica | Fórmula |
|---|---|
| Importe QE | Importe × QA % / 100 |
| Ponderado | Importe QE × Probabilidad / 100. Nulo si no hay probabilidad |
| Pipeline abierto | Σ Importe QE de las oportunidades abiertas no archivadas |
| Pipeline ponderado | Σ Ponderado de las que tienen probabilidad. «—» si no hay ninguna |
| Importe ganado | Σ Importe de las ganadas no archivadas |
| Disponibilidad del talento | 100 − Σ % de asignaciones activas hoy |
| Índice de cumplimiento | round(Cumplido / total × 100) |
| Caducidad de certificación | Fecha de obtención + Vigencia (meses) |
| Importe de inversión | Precio unitario × vouchers |
| Brecha de objetivo | Actual − Objetivo |

### 7.2 Reglas de periodo (informes mensuales)

1. Un periodo es un mes `AAAA-MM`. Las marcas de tiempo se asignan por su prefijo UTC.
2. Las oportunidades e iniciativas archivadas quedan fuera de todas las métricas.
3. Los resultados se fechan por la Fecha resolución. Los registros antiguos sin ella usan la fecha de última actualización.
4. Una iniciativa está **trabajada** en un mes si se creó, tuvo un evento de historial, comentario, acción (creada o completada) o comentario de acción en ese mes.
5. Una iniciativa está **completada** en el mes de su último evento que cambió la etapa (conversión o edición de etapa). Si nunca cambió, cuenta el mes de creación.
6. **Pipeline al cierre:** oportunidades creadas hasta el mes y no cerradas al último día del mes.
7. **Acuerdos próximos a vencer:** activos con fin de vigencia en los 90 días posteriores al cierre del mes.
8. **Top clientes:** los 5 con mayor importe de oportunidades generadas en el mes.
9. **Snapshots:**
   - Se generan de forma perezosa al arrancar y antes de responder los endpoints de informes, para cada mes cerrado sin snapshot. No hay cron porque la máquina se autodetiene.
   - Se guardan una sola vez y nunca se regeneran.
   - El mes en curso se calcula en vivo y no se guarda.

### 7.3 Informes por categoría

| Informe | Contenido |
|---|---|
| Iniciativas | No archivadas por etapa. Activas por categoría, prioridad (por defecto Media) y estado operativo |
| Oportunidades | Activas, resultados, pipeline QE y desglose por tipo |
| Acuerdos Marco | Activos, importe total, vencidos, por cliente y próximos a vencer (90 días desde hoy) |
| Proyectos | Proyectos por estado y activos, con filtro de año/mes por fecha de inicio |
| Servicios | Vínculos servicio–oportunidad y servicio–proyecto (NAQ + delivery), con origen Todos/Oportunidades/Proyectos. No excluye archivados ni otros ejercicios |
| Personas | Talentos por tower principal y por perfil. Tramos de disponibilidad: «Sin disponibilidad (0 % o menos)», «Disponibilidad baja (1–49 %)», «Disponibilidad media (50–99 %)», «Totalmente disponible (100 %)». Asignaciones que terminan en 30 días |
| Formación | Certificaciones por talento y plan de formación en tres pestañas (ver abajo) |

Los valores vacíos se agrupan como «Sin informar».

**Informe de Formación**

| Pestaña | Filas que incluye |
|---|---|
| Certificaciones | Todas las certificaciones por talento (Personas > Formación > Certificaciones por talento), en cualquier estado, y las filas del plan de formación cuyo curso del catálogo es una certificación («Tipos» distinto de Formación, por ejemplo «Certificación oficial»), para que también aparezcan las certificaciones en preparación |
| Cursos | Cursos internos o no oficiales del plan: cursos del catálogo con «Tipos» = Formación (por ejemplo, «Formación-CTTI-Modelo de Qualitat») y cursos escritos fuera del catálogo |
| Certificaciones y cursos | Las filas de las dos pestañas anteriores juntas, diferenciadas por la columna «Tipo» (Certificación / Curso) |

**Origen y regla de duplicados (pestaña Certificaciones).** Cada fila indica su «Origen»: «Certificación por talento», «Plan de formación» o «Certificación por talento y plan de formación». Si un talento tiene la misma certificación del catálogo registrada como certificación por talento y en el plan de formación, se muestra **una sola fila** con origen «Certificación por talento y plan de formación»:

- El estado, el año y las fechas de obtención y renovación salen de la certificación por talento.
- Las horas estimadas y dedicadas son la suma de las filas del plan de esa certificación; el avance y las fechas del plan salen de la fila más reciente.
- Si la certificación por talento no tiene año, se usa el del plan.
- Las filas del plan de cursos internos nunca se fusionan.

**Año.** Certificación por talento: el campo «Año», si no el año de la fecha de obtención, si no el de la fecha de finalización. Fila del plan: fecha de inicio, si no fin previsto, si no fin real. Sin ninguno, «Sin fecha» (al final).

**Estados.** Plan de formación: No iniciada, En curso, Completada. Certificación por talento: Obtenida, Pendiente y Caducada (calculado, como en Personas > Formación: una certificación obtenida cuya vigencia del catálogo ya ha terminado).

Las tres pestañas ofrecen lo mismo:

- **Cifras** (en este orden, de izquierda a derecha):

  | Pestaña | Cifras |
  |---|---|
  | Cursos | Cursos, Personas, Completadas, Horas estimadas, Horas dedicadas |
  | Certificaciones | Certificaciones, Personas, Obtenidas, En curso/pendientes, Caducadas, Renovación próxima, Horas estimadas, Horas dedicadas |
  | Certificaciones y cursos | Total, Certificaciones, Cursos, Personas, En curso/pendientes, Caducadas, Renovación próxima, Horas estimadas, Horas dedicadas, Certificaciones y cursos completados |

  - Renovación próxima: fecha de renovación en los próximos 90 días o ya vencida, sin fecha de finalización.
  - Con filtros, la primera cifra muestra «N de M».
- **Navegación desde las cifras:** cada cifra abre Personas > Formación filtrado exactamente a sus filas, respetando los filtros del informe. Una cifra a 0 no es pulsable.
  - Las filas de certificaciones por talento se abren en «Certificaciones por talento» y las del plan, en «Plan de formación» (en todos los años). Una fila con origen «Certificación por talento y plan de formación» pertenece a los dos.
  - Se abre la subpestaña que contiene más filas de la cifra (en empate, Certificaciones por talento). Las horas abren siempre el Plan de formación, donde se registran, y Caducadas y Renovación próxima abren Certificaciones por talento.
  - Las dos subpestañas reciben su parte del filtro, así que al cambiar de una a otra se ven el resto de filas de la cifra. El aviso «Filtro aplicado» indica cuántas filas se muestran y «Quitar filtro» lo elimina.
- **Filtros:** año, persona, curso o certificación y estado; además origen (Certificaciones y Certificaciones y cursos) y tipo (Certificaciones y cursos). «Limpiar filtros» los quita.
- **Gráficos:** por estado y por curso (o certificación).
- **Tabla por año:** año, filas, personas, completadas (obtenidas/completadas en las pestañas con certificaciones), horas estimadas y dedicadas.
- **Detalle del año:** al pulsar un año se despliega debajo su detalle: QA, curso o certificación, estado, avance con los colores del plan, horas y fechas del plan. Las pestañas con certificaciones añaden origen y fechas de obtención y renovación, y Certificaciones y cursos añade el tipo. Se pliega al pulsarlo de nuevo. El botón indica si está desplegado y funciona con teclado.
- **Exportar:** Excel o PDF (con el diseño de 6.8) con las cifras (mismas etiquetas y orden que en pantalla), los filtros aplicados, la tabla por año y el detalle de todas las filas con las mismas columnas. Archivo `informe-formacion-certificaciones-AAAA-MM-DD`, `informe-formacion-cursos-AAAA-MM-DD` o `informe-formacion-certificaciones-y-cursos-AAAA-MM-DD`, según la pestaña.

---

## 8. Datos maestros

| Maestro | Campos | Reglas |
|---|---|---|
| Clientes | Nombre (obligatorio, máximo 120, único sin distinguir mayúsculas), Sector | Estado Activo/Inactivo. La tabla muestra la columna «Vínculos» con el número de oportunidades, iniciativas, acuerdos marco y proyectos que referencian al cliente, archivados incluidos (por ejemplo, «2 oport. · 1 inic. · 1 acuerdo · 1 proy.»; «Sin vínculos» si no hay ninguno). Se ordena por el total |
| LoB | Nombre, Descripción | No se puede desactivar mientras la usen towers, oportunidades o iniciativas (409) |
| Towers | Nombre, Responsable (obligatorio), LoB (máximo una) | Sin estado activo/inactivo |
| Responsables | Nombre, Correo electrónico (opcional) | Estado Activo/Inactivo |
| Servicios | Nombre (único por ejercicio), Descripción, Ejercicio, Enlaces | Estado Activo/Inactivo, acción «Detalles» |

**Desactivar.** Conserva los vínculos. Aviso: «Registro desactivado. Sus vínculos se mantienen.»

**Eliminar.** Se bloquea con HTTP 409 si el registro tiene vínculos. El mensaje los detalla, por ejemplo «No se puede eliminar el cliente «X»: tiene vínculos con 2 oportunidades y 1 proyecto.»

| Maestro | Vínculos que impiden eliminar |
|---|---|
| Clientes | Oportunidades, iniciativas, acuerdos, asignaciones, proyectos |
| Towers | Oportunidades, iniciativas, asignaciones, proyectos, talentos |
| LoB | Towers, oportunidades, iniciativas, asignaciones, talentos |
| Servicios | Oportunidades, iniciativas, aplicaciones NAQ, proyectos |
| Responsables | Towers, oportunidades (como responsable o responsable de propuestas), iniciativas, acuerdos |

**Ejercicios** (años 2000 a 2100):

- «Nuevo ejercicio» puede copiar los servicios activos del año anterior; omite los nombres que ya existen.
- Un ejercicio solo se elimina si no tiene servicios.
- El año en curso aparece marcado «(actual)». Si no existe, se muestra un aviso.

**Carga inicial (seed).** Al arrancar, desde `SEED_DIR`, se cargan estos datos solo en tablas vacías:

- Catálogo de actividades por niveles, Catálogo de formación, Plan de formación y cartera NAQ (CSV).
- Catálogo de certificaciones (JSON).

Cada conjunto se marca para no volver a importarse. Los datos privados no se incluyen en la imagen Docker.

---

## 9. Integraciones, API, persistencia, versionado y despliegue

### 9.1 API REST (JSON, sesión por cookie)

| Método | Ruta | Propósito |
|---|---|---|
| GET | /api/health | Estado del servicio |
| GET | /api/version | Versión (de package.json) |
| POST | /api/auth/register | Registro con código de invitación |
| POST | /api/auth/login | Inicio de sesión |
| POST | /api/auth/logout | Cierre de sesión |
| POST | /api/auth/activity | Renovar la sesión deslizante |
| GET | /api/me | Usuario actual, con perfil, permisos efectivos y si debe cambiar la contraseña |
| POST | /api/me/password | Cambiar la propia contraseña (exige la actual) |
| GET/POST | /api/admin/users | Usuarios (listar / crear con contraseña inicial) |
| PATCH | /api/admin/users/:id | Editar nombre, email, perfil o estado activo |
| POST | /api/admin/users/:id/reset-password | Restablecer la contraseña de otro usuario |
| GET/POST | /api/admin/profiles | Perfiles (listar con n.º de usuarios / crear) |
| PATCH/DELETE | /api/admin/profiles/:id | Editar / eliminar un perfil |
| GET | /api/users | Usuarios (asignación y menciones) |
| GET | /api/notifications | 50 últimas notificaciones + no leídas |
| POST | /api/notifications/read-all | Marcar todas como leídas |
| POST | /api/notifications/:id/read | Marcar una como leída |
| GET/POST | /api/{opportunities\|initiatives\|agreements\|delivery-projects}/:id/comments | Listar / crear comentarios |
| PATCH/DELETE | /api/comments/:id | Editar / eliminar un comentario (solo el autor) |
| GET | /api/reports/monthly?year= | Agregados mensuales del año |
| GET | /api/reports/monthly-snapshots | Lista de snapshots |
| GET | /api/reports/monthly-snapshots/:period | Snapshot `AAAA-MM` |
| GET | /api/reports/monthly-live | Informe del mes en curso |
| GET/POST | /api/service-years | Ejercicios |
| POST | /api/service-years/:y/copy-from/:src | Copiar servicios entre ejercicios |
| DELETE | /api/service-years/:y | Eliminar un ejercicio vacío |
| GET/POST | /api/{clients\|towers\|people\|services\|lobs} | Maestros (`services?year=`) |
| PATCH/DELETE | /api/{maestro}/:id | Editar / eliminar un maestro |
| GET/POST | /api/initiatives (`?archived=1`) | Iniciativas |
| PATCH/DELETE | /api/initiatives/:id | Editar / eliminar |
| POST | /api/initiatives/:id/archive, /restore | Archivar / restaurar |
| POST | /api/initiatives/:id/convert | Convertir en oportunidad |
| DELETE | /api/initiatives/:id/opportunities/:oppId | Desvincular una oportunidad |
| GET | /api/initiatives/:id/events | Historial |
| GET/POST | /api/opportunities (`?archived=1`) | Oportunidades |
| PATCH/DELETE | /api/opportunities/:id | Editar / eliminar |
| POST | /api/opportunities/:id/archive, /restore | Archivar / restaurar |
| GET | /api/opportunities/:id/events?limit= | Historial |
| GET/POST | /api/agreements | Acuerdos Marco |
| PATCH/DELETE | /api/agreements/:id | Editar / eliminar |
| GET | /api/agreements/:id/events | Historial |
| GET/POST | /api/{initiatives\|opportunities\|agreements\|delivery-projects\|performance-reviews}/:id/actions | Notas y acciones |
| GET | /api/actions | Acciones con fecha (calendario) |
| PATCH/DELETE | /api/actions/:id | Editar / eliminar una acción |
| POST | /api/actions/:id/comments | Comentar una acción |
| GET | /api/opportunity-milestones, /api/project-milestones | Hitos (calendario) |
| GET/POST | /api/{opportunities\|delivery-projects}/:id/milestones | Hitos del registro |
| PATCH/DELETE | /api/milestones/:id | Editar / eliminar un hito |
| GET | /api/{delivery-projects\|performance-reviews}/:id/events | Historial |
| GET/POST, PATCH/DELETE `/:id` | /api/{talents, activity-catalog, talent-skills, assignments, performance-reviews, training-catalog, talent-certifications, training-strategies, training-plan, projects, delivery-projects} | Colecciones operativas |
| GET | /api/<colección>/:id/links | Vínculos que bloquean la eliminación |
| POST | /api/talents/reorder | Reordenar talentos |
| GET | /resources/* | Recursos privados (requiere sesión y permiso de Recursos) |

Todas las rutas, salvo `health`, `version`, `register` y `login`, exigen sesión y el permiso del módulo según 3.3. Sin permiso responden 403.

### 9.2 Integraciones externas

- No hay integraciones de sistema a sistema.
- Las relaciones con otros sistemas son enlaces:
  - SharePoint y QA-Aceleradores-Demos, en Recursos.
  - SAP SuccessFactors, en Vacaciones, con userscript opcional del lado del navegador.
  - El campo ICRM, como referencia manual al CRM corporativo.

### 9.3 Persistencia

- **Base de datos:** SQLite (`node:sqlite`) en `CRM_DB_PATH`. Por defecto `./data/app.db`; en producción `/data/app.db` sobre un volumen persistente.
- **Identificadores:** `OP-######`, `IN-######` y `AM-######`.
- **Borrado:** archivado lógico para oportunidades e iniciativas, y borrado físico protegido por vínculos.

### 9.4 Configuración

| Variable | Uso | Por defecto |
|---|---|---|
| NODE_ENV | Modo | — (`production` en la imagen) |
| PORT | Puerto HTTP | 8080 |
| CRM_DB_PATH | Ruta de la base de datos | ./data/app.db |
| DIST_DIR | SPA compilada | — (`/app/dist` en Fly) |
| RESOURCES_DIR | Documentos privados | ./content/resources |
| SEED_DIR | Datos de carga inicial | ./content/seed |
| SESSION_SECRET | Firma de la cookie | Obligatoria en producción |
| INVITE_CODE | Código de registro | Vacío = registro cerrado |
| TRUST_PROXY | Confiar en el proxy (IP del cliente) | `true` en Fly |

### 9.5 Versionado

- La versión vive en `package.json` (2.12.0). `/api/version` la expone y la UI la muestra.
- Los commits siguen el estilo de commits convencionales.

### 9.6 Despliegue (Fly.io)

| Elemento | Valor |
|---|---|
| Aplicación | `qe-oc`, región `ams` |
| Imagen | Dockerfile multi-etapa: build con Vite sobre `node:24-alpine` y ejecución con `node server/index.js` (solo módulos nativos, sin `node_modules`) |
| Servicio | Puerto interno 8080, `force_https`, autoparada y autoarranque, mínimo 0 máquinas |
| Volumen | `crm_data_final` montado en `/data` (base de datos, recursos y seed) |
| Máquina | 1 CPU compartida, 1 GB de RAM |
| CI/CD | GitHub Action `fly-deploy.yml` en cada push a `main`. Requiere el secreto `FLY_API_TOKEN` |

```mermaid
flowchart LR
  Dev[Push a main] --> GHA[GitHub Actions: fly-deploy.yml]
  GHA --> Fly[Fly.io build Dockerfile]
  Fly --> VM[Máquina qe-oc :8080]
  VM --> Vol[(Volumen /data: app.db, resources, seed)]
  User[Navegador] -->|HTTPS| VM
```

### 9.7 Modelo de datos

Base de datos relacional SQLite (`node:sqlite`), con claves foráneas activas (comportamiento por defecto del driver). El diagrama muestra las entidades principales y sus relaciones. Se omiten las tablas técnicas (`schema_meta`, `service_years`) y algunos campos.

```mermaid
erDiagram
  PROFILES ||--o{ USERS : "asigna permisos"
  USERS ||--o{ SESSIONS : "inicia"
  USERS ||--o{ NOTIFICATIONS : "recibe"
  USERS ||--o{ ENTITY_COMMENTS : "escribe"
  CLIENTS ||--o{ INITIATIVES : "tiene"
  CLIENTS ||--o{ FRAMEWORK_AGREEMENTS : "firma"
  CLIENTS ||--o{ DELIVERY_PROJECTS : "contrata"
  TOWERS ||--o{ INITIATIVES : "tower principal"
  INITIATIVES }o--o{ TOWERS : "initiative_towers"
  INITIATIVES }o--o{ LOBS : "initiative_lobs"
  INITIATIVES }o--o{ SERVICES : "initiative_services"
  PEOPLE ||--o{ TOWERS : "es responsable"
  PEOPLE ||--o{ INITIATIVES : "es responsable o bid manager"
  PEOPLE ||--o{ FRAMEWORK_AGREEMENTS : "es responsable"
  INITIATIVES ||--o| OPPORTUNITIES : "se convierte en"
  OPPORTUNITIES ||--o{ OPPORTUNITY_MILESTONES : "hitos"
  OPPORTUNITIES ||--o{ CARD_EVENTS : "historial"
  OPPORTUNITIES }o--o{ SERVICES : "opportunity_services"
  OPPORTUNITIES }o--o{ TOWERS : "opportunity_towers"
  OPPORTUNITIES }o--o{ LOBS : "opportunity_lobs"
  OPPORTUNITIES ||--o{ DELIVERY_PROJECTS : "origina"
  DELIVERY_PROJECTS ||--o{ PROJECT_MILESTONES : "hitos"
  DELIVERY_PROJECTS }o--o{ SERVICES : "delivery_project_services"
  PROJECTS }o--o{ SERVICES : "project_services (NAQ)"
  TALENTS ||--o{ DELIVERY_PROJECTS : "es responsable"
  TALENTS }o--o{ LOBS : "talent_lobs"
  TALENTS }o--o{ TOWERS : "talent_towers"
  TALENTS ||--o{ TALENT_SKILLS : "tiene"
  ACTIVITY_CATALOG ||--o{ TALENT_SKILLS : "define"
  TALENTS ||--o{ ASSIGNMENTS : "se asigna"
  TALENTS ||--o{ TRAINING_PLAN : "planifica"
  TRAINING_CATALOG ||--o{ TRAINING_PLAN : "curso"
  TALENTS ||--o{ TALENT_CERTIFICATIONS : "obtiene"
  TRAINING_CATALOG ||--o{ TALENT_CERTIFICATIONS : "certificación"
  TALENTS ||--o{ PERFORMANCE_REVIEWS : "objetivos"
```

| Agrupación | Entidades | Notas |
|---|---|---|
| Identidad y acceso | `users`, `sessions` | La sesión se guarda como hash del token |
| Maestros | `clients`, `lobs`, `towers`, `people`, `services` | Se desactivan en lugar de borrarse cuando tienen vínculos |
| Comercial | `initiatives`, `opportunities`, `framework_agreements`, `opportunity_milestones` y tablas de relación N:M | La oportunidad puede nacer de una iniciativa (`initiative_id`) |
| Delivery | `delivery_projects`, `projects` (NAQ), `project_milestones` y tablas de servicios | `opportunity_id` pasa a nulo si se borra la oportunidad |
| Personas | `talents`, `talent_skills`, `activity_catalog`, `assignments`, `performance_reviews` | Datos personales de empleados (ver 11.2) |
| Formación | `training_catalog`, `training_plan`, `talent_certifications`, `training_strategies` | El campo «Tipos» del catálogo separa cursos de certificaciones |
| Transversal | `record_actions`, `record_action_comments`, `entity_comments`, `notifications`, `workspace_links`, `entity_events`, `card_events` | Historial, notas, comentarios y enlaces de cualquier registro |
| Informes | `monthly_reports` | Snapshot inmutable por mes (`YYYY-MM`) |

**Requisitos de integridad del modelo**

| ID | Requisito | Estado actual |
|---|---|---|
| RD-01 | Integridad referencial en base de datos: no puede haber registros huérfanos | Cumple: claves foráneas con `CASCADE` o `SET NULL` según el caso |
| RD-02 | Los borrados de maestros y catálogos con vínculos se bloquean o se sustituyen por desactivación | Cumple: el servidor bloquea el borrado con vínculos |
| RD-03 | Las reglas de negocio se validan en el servidor, no solo en el formulario (estados permitidos, rangos, longitudes, referencias existentes) | Parcial: hay validación de longitudes, rangos y referencias, pero no de transiciones de estado (punto 15 de la sección 12) |
| RD-04 | Las operaciones compuestas son atómicas | Cumple: transacciones explícitas en la conversión, los snapshots y el seed |
| RD-05 | Los importes se guardan con un tipo numérico exacto, no como texto | Pendiente: `amount` es `TEXT` en oportunidades e iniciativas |
| RD-06 | Las fechas de negocio se guardan con formato ISO 8601 validado | Parcial: «Fin de vigencia» de los acuerdos es texto libre (punto 4 de la sección 12) |

---

## 10. Requisitos no funcionales

### 10.1 Situación actual verificada

| Categoría | Requisito verificado |
|---|---|
| Seguridad | Contraseñas con scrypt. Cookie firmada con HMAC. Protección CSRF por mismo origen. Límite de 5 intentos en 15 minutos en login y registro |
| Seguridad | Recursos privados con `Cache-Control: private`, `X-Frame-Options: SAMEORIGIN`, bloqueo de path traversal y lista blanca de extensiones (html, png, webp, jpg, jpeg, svg, css, js). Sin sesión: 401, o 302 a `/` en navegación |
| Seguridad | Comentarios y menciones mostrados como texto, sin HTML. Enlaces solo http(s), con `noopener` |
| Seguridad | Los datos privados (seed y recursos) no se incluyen en la imagen porque el repositorio es público |
| Sesión | Caducidad por inactividad de 5 minutos |
| Actualización | Refresco cada 20 s con la pestaña visible |
| Disponibilidad | Una sola máquina con autoparada. El primer acceso puede sufrir arranque en frío |
| Integridad | Transacciones en operaciones compuestas (conversión, snapshots, seed). Validación en servidor de longitudes, rangos y referencias |
| Trazabilidad | Historial de cambios por registro |
| Usabilidad | Interfaz en español, etiquetas ARIA, accesibilidad por teclado (reordenar con Alt + flechas), vistas adaptadas |
| Portabilidad | Ejecución sin dependencias en tiempo de ejecución (solo módulos nativos de Node) |

### 10.2 Objetivos medibles

Valores objetivo propuestos para validar con el responsable del servicio. El estado indica si hoy se cumplen o se miden.

| ID | Categoría | Requisito | Objetivo | Estado actual |
|---|---|---|---|---|
| RNF-01 | Rendimiento | Tiempo de respuesta de la API en lecturas y escrituras habituales | p95 < 300 ms con la máquina arrancada | A verificar: no se mide |
| RNF-02 | Rendimiento | Interacciones de interfaz (abrir ficha, mover en Kanban, filtrar una tabla) | < 200 ms percibidos | A verificar |
| RNF-03 | Rendimiento | Primer acceso tras inactividad (arranque en frío) | < 10 s, con un mensaje de carga visible | Parcial: la autoparada de Fly provoca arranque en frío sin objetivo definido |
| RNF-04 | Rendimiento | Generación de exportaciones Excel/PDF | < 5 s para 1.000 filas | A verificar |
| RNF-05 | Disponibilidad | Disponibilidad mensual en horario laboral (L–V, 8–19 h CET) | ≥ 99,5 % | A verificar: una sola máquina, sin monitorización |
| RNF-06 | Continuidad | Pérdida máxima de datos (RPO) y tiempo de recuperación (RTO) | RPO ≤ 24 h, RTO ≤ 4 h | Pendiente: no hay backups (RS-11) |
| RNF-07 | Trazabilidad | Auditoría de cambios con autor, fecha, acción, **valor anterior y valor nuevo** de cada campo | 100 % de las entidades de negocio y de personas | Parcial: `entity_events` guarda autor, fecha, acción y campos cambiados; el valor anterior y el nuevo solo en algunos casos (por ejemplo, el cambio de fase al convertir una iniciativa) |
| RNF-08 | Trazabilidad | El historial es **inmutable**: no se puede editar ni borrar desde la aplicación, tampoco al eliminar el registro | Conservación según la política de RL-07 | Pendiente: al eliminar un registro se borran sus eventos (`DELETE FROM entity_events`, `card_events` con `ON DELETE CASCADE`) |
| RNF-09 | Trazabilidad | Los borrados quedan registrados con una copia de los datos eliminados | 100 % de los borrados | Pendiente |
| RNF-10 | Escalabilidad | Volumen soportado sin degradación | 50 usuarios concurrentes y 50.000 registros | A verificar |
| RNF-11 | Compatibilidad | Navegadores soportados | Últimas dos versiones de Chrome, Edge y Firefox; Safari 17 o superior | A verificar |
| RNF-12 | Usabilidad | Diseño responsive | Plenamente funcional desde 1280 px. Consulta y acciones básicas en tablet (≥ 768 px). Lectura en móvil | Parcial: hay puntos de corte en 1320, 900 y 620 px, sin pruebas formales en dispositivos |
| RNF-13 | Usabilidad | Idioma | Toda la interfaz en español neutro y formatos de fecha y número es-ES | Cumple |
| RNF-14 | Interoperabilidad | Exportar cualquier tabla, informe o ficha a Excel y PDF | 100 % de tablas e informes | Parcial: Informes y Certificaciones por talento; el resto de tablas no exporta |
| RNF-15 | Observabilidad | Logs estructurados de errores del servidor y alertas ante caídas | Alerta en < 5 min | Pendiente |

### 10.3 Estrategia de calidad y pruebas

Como herramienta de un equipo de Quality Engineering, la aplicación debe ser un ejemplo de buenas prácticas de calidad.

**Situación actual:** 54 ficheros de prueba con `node --test` (cliente y servidor) y 742 pruebas en la versión 2.12.0, que se ejecutan en local. El despliegue a Fly.io no depende de que pasen.

| ID | Requisito | Estado actual |
|---|---|---|
| QA-01 | Pruebas automatizadas obligatorias en los **flujos críticos**: fórmulas de importe y ponderado, métricas e informes mensuales, conversión de iniciativa en oportunidad, reglas de borrado y desactivación de maestros, autenticación y sesión, acceso a recursos privados | Cumple: cubiertos por las pruebas actuales |
| QA-02 | Pruebas de **permisos por rol** para cada endpoint en cuanto exista la matriz de 3.4 | Cumple (2.12.0): la tabla de rutas y los 403 por perfil se prueban en `server/userProfiles.test.js` |
| QA-03 | Pruebas de **integridad de la auditoría**: todo cambio genera su evento y el historial no se puede alterar | Parcial: se prueba que se generan eventos, no su inmutabilidad (RNF-08) |
| QA-04 | El pipeline de CI ejecuta `npm test` y `npm run build` **antes** de desplegar, y bloquea el despliegue si fallan | Pendiente: el workflow solo ejecuta `flyctl deploy` |
| QA-05 | Pruebas de extremo a extremo en navegador (por ejemplo, Playwright) para los recorridos principales: login, crear y mover una oportunidad, abrir el informe mensual, exportar | Pendiente: la interfaz se valida solo con pruebas unitarias y de estructura |
| QA-06 | Prueba de regresión por cada bug corregido en producción | Cumple como práctica (por ejemplo, el informe mensual en blanco de la versión 2.6.0) |
| QA-07 | Análisis automatizado de accesibilidad (axe-core) sobre las pantallas principales | Pendiente (relacionado con RA-01) |
| QA-08 | Escaneo de dependencias y de vulnerabilidades en CI | Pendiente (RS-12) |

---

## 11. Requisitos legales, regulatorios y de cumplimiento

> **Aviso.** Esta sección recoge requisitos razonables derivados de la normativa aplicable y de buenas prácticas. Para cada uno se indica el estado actual comprobado en el código. **No sustituye el análisis del Delegado de Protección de Datos (DPO) ni del área legal de SEIDOR**, que deben validar la aplicabilidad, las bases jurídicas y los plazos.

Leyenda de estado:
- **Cumple**: implementado y verificado en el código.
- **Parcial**: implementado en parte.
- **Pendiente**: no implementado.
- **A verificar**: depende de procesos o contratos ajenos al código.

### 11.1 Marco normativo de referencia

| Norma | Ámbito de aplicación en la aplicación |
|---|---|
| Reglamento (UE) 2016/679 (RGPD) | Tratamiento de datos personales de usuarios, empleados (talentos) y contactos comerciales |
| Ley Orgánica 3/2018 (LOPDGDD) | Desarrollo español del RGPD. Arts. 87–91 sobre derechos digitales en el ámbito laboral |
| Real Decreto Legislativo 2/2015 (Estatuto de los Trabajadores), art. 20.3 y art. 64 | Evaluación y control de la actividad laboral; información a la representación legal de los trabajadores |
| Ley 34/2002 (LSSI-CE), art. 22.2 | Uso de cookies y almacenamiento local en el navegador |
| ISO/IEC 27001 y 27701 (buenas prácticas / política corporativa) | Seguridad de la información y gestión de la privacidad |
| Esquema Nacional de Seguridad (RD 311/2022) | Solo si se tratan datos de clientes del sector público español. **A verificar** |
| Directiva (UE) 2022/2555 (NIS2) | Según la clasificación corporativa de SEIDOR. **A verificar** |
| WCAG 2.1 AA / EN 301 549 | Accesibilidad. Obligatoria por RD 1112/2018 solo en el sector público; buena práctica en uso interno |

### 11.2 Inventario de datos personales tratados

| Origen (tabla) | Interesados | Datos | Sensibilidad |
|---|---|---|---|
| `users` | Usuarios de la aplicación | Email, nombre, hash de contraseña (scrypt), rol, fecha de alta | Media |
| `sessions` | Usuarios | Hash del token, fechas de creación, caducidad y última actividad | Baja |
| `talents`, `talent_lobs`, `talent_towers` | Empleados del equipo QE | Nombre, apellidos, ubicación, categoría, perfil, nivel, rol, LoB y towers | Media |
| `talent_skills`, `assignments` | Empleados | Competencias, nivel y asignaciones a proyectos | Media |
| `performance_reviews` | Empleados | Objetivos anuales, estado (Cumplido / No cumplido), comentarios de resultado, notas | **Alta**: evaluación del desempeño laboral |
| `talent_certifications`, `training_plan` | Empleados | Formación y certificaciones obtenidas o previstas | Media |
| `entity_comments`, `record_action_comments`, notas | Usuarios y terceros mencionados | Texto libre, menciones y autor | Variable: el texto libre puede contener cualquier dato |
| `card_events`, `entity_events`, `notifications` | Usuarios | Autor (`user_name`) y fecha de cada cambio; destinatario de avisos | Baja |
| `people` (responsables), oportunidades e iniciativas | Responsables internos y, potencialmente, contactos de clientes | Nombre y relación con el registro | Baja–Media |

No se prevé el tratamiento de categorías especiales de datos (art. 9 RGPD, como salud o afiliación sindical). Sin embargo, los campos de texto libre no lo impiden.

### 11.3 Finalidades y bases de legitimación (propuesta para validar con el DPO)

| Finalidad | Base jurídica propuesta (art. 6 RGPD) |
|---|---|
| Gestión de cuentas y acceso | 6.1.b (relación laboral o contractual) y 6.1.f (interés legítimo en la seguridad) |
| Gestión del pipeline comercial | 6.1.f (interés legítimo de SEIDOR) |
| Gestión de talento, asignaciones y formación | 6.1.b (ejecución del contrato laboral) |
| Evaluación del desempeño | 6.1.b, junto con información previa al empleado (art. 20.3 ET y art. 87–91 LOPDGDD) |
| Trazabilidad e historial de cambios | 6.1.f (seguridad e integridad) y 6.1.c si lo exige una política interna |

### 11.4 Requisitos de protección de datos (RGPD / LOPDGDD)

| ID | Requisito | Referencia | Estado actual | Evidencia / observación |
|---|---|---|---|---|
| RL-01 | Mostrar en el registro y en el login una cláusula informativa de primera capa (responsable, finalidades, base jurídica, derechos, contacto del DPO) con enlace a la política completa | Arts. 13 RGPD y 11 LOPDGDD | Pendiente | `AuthScreen` no incluye ningún aviso de privacidad |
| RL-02 | Registrar los tratamientos en el Registro de Actividades de Tratamiento (RAT) corporativo | Art. 30 RGPD | A verificar | Proceso organizativo |
| RL-03 | Informar a los empleados (y a su representación legal, si procede) del tratamiento de sus datos de talento y desempeño antes de usarlos | Art. 20.3 y 64 ET; arts. 87–91 LOPDGDD | A verificar | Los datos de talento se cargan desde CSV mediante seed |
| RL-04 | Restringir el acceso a la evaluación del desempeño al empleado, a su responsable y a RR. HH. (mínimo privilegio) | Arts. 5.1.f, 25 y 32 RGPD | **Parcial** | Desde 2.12.0 el módulo «Evaluación de desempeño» tiene permisos propios y se puede retirar por perfil. Falta restringirlo a las evaluaciones propias o del equipo a cargo (alcance) |
| RL-05 | Implantar un control de acceso por roles (RBAC) que separe al menos la gestión comercial, la gestión de personas y la administración | Art. 25 RGPD | Cumple (2.12.0) | Perfiles configurables con permisos por módulo y acción, aplicados en el servidor (3.3). El filtrado por alcance de 3.4 sigue pendiente |
| RL-06 | Minimización: recoger solo los datos necesarios y advertir en los campos de texto libre que no se introduzcan datos personales innecesarios ni de categorías especiales | Art. 5.1.c RGPD | Parcial | Los campos estructurados son proporcionados; el texto libre no lleva advertencia |
| RL-07 | Definir y aplicar plazos de conservación por tipo de dato, con borrado o anonimización automática al vencer (por ejemplo, desempeño: N años tras el ejercicio; usuarios: baja + N meses) | Art. 5.1.e RGPD | Parcial | Solo se purgan las sesiones caducadas (`DELETE FROM sessions WHERE expires_at <= ?`). No hay política para el resto |
| RL-08 | Derecho de acceso y portabilidad: poder exportar todos los datos de una persona (usuario o talento) en formato estructurado (JSON/CSV/Excel) | Arts. 15 y 20 RGPD | Parcial | Existen exportaciones a PDF/Excel de certificaciones y de Informes, pero no una exportación completa por interesado |
| RL-09 | Derecho de rectificación sobre los datos de talento y de usuario | Art. 16 RGPD | Parcial | Los talentos se editan desde la UI; el usuario no puede editar su nombre ni su email |
| RL-10 | Derecho de supresión: dar de baja usuarios y talentos, eliminando o anonimizando sus datos, incluidas las referencias denormalizadas (`user_name` en historial y comentarios) | Art. 17 RGPD | Pendiente | No existe endpoint para eliminar usuarios. El borrado de talentos con datos vinculados está por verificar |
| RL-11 | Derecho de oposición y limitación: poder marcar un registro como «limitado» (visible pero no editable ni exportable) | Arts. 18 y 21 RGPD | Pendiente | — |
| RL-12 | Procedimiento documentado para atender los derechos en el plazo de un mes | Art. 12.3 RGPD | A verificar | Proceso organizativo |
| RL-13 | Evaluación de Impacto (EIPD) o, como mínimo, un análisis de riesgos documentado, dada la evaluación sistemática de empleados | Art. 35 RGPD; lista AEPD art. 35.4 | A verificar | Recomendable por el módulo de desempeño |
| RL-14 | Contrato de encargado del tratamiento (DPA) con el proveedor de hosting | Art. 28 RGPD | A verificar | Fly.io aloja la máquina y el volumen con los datos |
| RL-15 | Transferencias internacionales: mantener los datos en la UE y verificar la cobertura del proveedor (EU-US Data Privacy Framework o cláusulas contractuales tipo) | Cap. V RGPD | Parcial | `primary_region = 'ams'` (Ámsterdam, UE). Fly.io es una empresa estadounidense, por lo que hay que verificar el DPF o las cláusulas tipo |
| RL-16 | Procedimiento de gestión de brechas con notificación a la AEPD en 72 h y registro de incidentes | Arts. 33–34 RGPD | A verificar | Requiere los logs de seguridad de RL-22 |
| RL-17 | Controlar las exportaciones de datos personales (PDF/Excel): restringirlas por rol, registrarlas en la auditoría y añadir una marca de «Confidencial» al documento | Arts. 5.1.f y 32 RGPD | Pendiente | Las exportaciones de certificaciones y de Informes (incluido el detalle por persona de Certificaciones y Cursos) están disponibles para cualquier usuario |
| RL-18 | Userscript de SAP SuccessFactors: debe limitarse a la navegación, sin extraer ni enviar datos de ausencias al CRM | Art. 5.1.b RGPD | Cumple | `public/sap-team-absence.user.js` solo abre el calendario del equipo en el dominio de SuccessFactors |

### 11.5 Requisitos de seguridad de la información

| ID | Requisito | Referencia | Estado actual | Evidencia / observación |
|---|---|---|---|---|
| RS-01 | Almacenar las contraseñas con un algoritmo de derivación robusto y sal | Art. 32 RGPD; ISO 27001 A.8.5 | Cumple | scrypt |
| RS-02 | Política de contraseñas: longitud mínima de 12, comprobación frente a contraseñas filtradas | NIST SP 800-63B | Parcial | Mínimo actual: 8 caracteres (`PASSWORD_MIN_LENGTH`) |
| RS-03 | Autenticación corporativa (SSO con Entra ID / SAML / OIDC) o MFA | ISO 27001 A.8.5 | Pendiente | Hoy hay usuario y contraseña con código de invitación |
| RS-04 | Cookie de sesión `HttpOnly`, `Secure` y `SameSite`, firmada | OWASP ASVS V3 | Cumple | `HttpOnly`, `SameSite=Lax`, `Secure` en producción y HMAC |
| RS-05 | Cierre de sesión por inactividad | ENS op.acc.6 | Cumple | 5 minutos |
| RS-06 | Limitar los intentos de login de forma persistente y compartida entre instancias | OWASP ASVS V2.2 | Parcial | Límite de 5 intentos en 15 minutos, pero guardado en memoria |
| RS-07 | Forzar HTTPS y enviar la cabecera HSTS | OWASP ASVS V9 | Parcial | `force_https = true` en Fly; falta `Strict-Transport-Security` |
| RS-08 | Cabeceras de seguridad globales: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options` | OWASP ASVS V14.4 | Parcial | `X-Frame-Options` solo en los recursos privados |
| RS-09 | Registro de auditoría de seguridad: logins correctos y fallidos, altas de usuario, exportaciones y accesos a datos de desempeño, con conservación definida | Art. 32 RGPD; ENS op.exp.8 | Parcial | El historial registra cambios de negocio y, desde 2.12.0, las altas, cambios, desactivaciones y restablecimientos de usuarios y los cambios de perfiles y permisos. No registra logins ni accesos a datos |
| RS-10 | Cifrado de los datos en reposo (volumen y copias) | Art. 32.1.a RGPD | A verificar | Depende del cifrado de volúmenes de Fly.io |
| RS-11 | Copias de seguridad periódicas cifradas, con RPO/RTO definidos y pruebas de restauración | Art. 32.1.c RGPD; ISO 27001 A.8.13 | Pendiente | No hay mecanismo de backup en el repositorio; los datos viven en un único volumen `/data` |
| RS-12 | Gestión de vulnerabilidades de dependencias (por ejemplo, `npm audit` o Dependabot en CI) | ISO 27001 A.8.8 | Parcial | Superficie reducida (sin dependencias en tiempo de ejecución), pero sin escaneo automatizado |
| RS-13 | Gestión de secretos fuera del repositorio | ISO 27001 A.8.24 | Cumple | `SESSION_SECRET` y `FLY_API_TOKEN` como secretos |
| RS-14 | No publicar datos privados en artefactos públicos | Art. 32 RGPD | Cumple | Un test impide colocar datos en `public/`; los recursos se sirven solo con sesión |
| RS-15 | Gestión del ciclo de vida de las cuentas: revocar el acceso cuando un empleado sale y revisar periódicamente los usuarios activos | ISO 27001 A.5.18 | Cumple (2.12.0) | «Usuarios y perfiles» permite desactivar cuentas (cierra sus sesiones al momento), ver el último acceso y revisar los usuarios activos. La revisión periódica es un proceso organizativo |

### 11.6 Requisitos de cookies y almacenamiento local

| ID | Requisito | Estado actual |
|---|---|---|
| RC-01 | Usar solo cookies técnicas estrictamente necesarias (exentas de consentimiento según el art. 22.2 LSSI-CE) | Cumple: solo `crm_session` |
| RC-02 | Informar en la política de privacidad o de cookies del uso de la cookie de sesión y del `localStorage` para preferencias | Pendiente |
| RC-03 | No introducir analítica ni terceros sin un mecanismo de consentimiento previo | Cumple: no hay scripts de terceros |

### 11.7 Requisitos de accesibilidad

| ID | Requisito | Estado actual |
|---|---|---|
| RA-01 | Cumplir WCAG 2.1 nivel AA (contraste, foco visible, textos alternativos, formularios etiquetados) | Parcial: hay etiquetas ARIA y navegación por teclado, sin auditoría formal |
| RA-02 | Ofrecer alternativas de teclado a las interacciones de arrastrar y soltar (Kanban, reordenación) | Parcial: Alt + flechas para reordenar; verificar el Kanban |
| RA-03 | Acompañar los gráficos de informes con la tabla de datos o un texto alternativo | A verificar |

### 11.8 Priorización recomendada

| Prioridad | Requisitos | Motivo |
|---|---|---|
| **Alta** | RL-04, RL-05, RL-01, RL-03, RL-14, RS-11 | Exposición de evaluaciones de desempeño a todos los usuarios, falta de información a los interesados, contrato con el hosting y riesgo de pérdida total de datos |
| **Media** | RL-07, RL-10, RL-08, RL-13, RS-09, RS-15, RS-07, RS-08, RL-17 | Derechos de los interesados, conservación, trazabilidad y endurecimiento |
| **Baja** | RS-02, RS-03, RS-06, RS-12, RC-02, RA-01..03, RL-11 | Mejoras de madurez y buenas prácticas |

---

## 12. Observaciones / puntos abiertos

1. **Versión del README.** El README indica 1.1.0, frente a 2.12.0 en package.json. También describe Nginx sirviendo una app estática y dice que no usa `SESSION_SECRET`. El Dockerfile real ejecuta Node (`server/index.js`) con API y sesión. El README está desactualizado.
2. **PEP.** El texto de ayuda lo presenta como «Obligatorio» para Ganada, pero ni el cliente ni el servidor lo validan.
3. **Estado de Acuerdos Marco.** Siempre se crean como `active` y no hay UI ni API para cambiarlo. El estado «Inactivo» es inalcanzable, aunque los informes y el calendario lo contemplan.
4. **Fin de vigencia.** En el servidor es texto libre de máximo 40, no una fecha validada. Los valores que no son fecha ISO se ignoran en los cálculos de vencimiento y no muestran el indicador «Vence en N días» (6.9).
5. **Roles (resuelto en 2.12.0).** Antes `admin` y `member` no tenían diferencias funcionales. Ahora los permisos dependen del perfil de cada usuario (3.3 y 5.10). El rol técnico se conserva por compatibilidad.
6. **Fórmula de ponderado.** La especificación de referencia (openspec) define Importe × Probabilidad. El código aplica (Importe × QA %) × Probabilidad.
7. **Borrado físico.** La especificación de referencia indica que no hay borrado físico. El código permite eliminar de forma definitiva oportunidades, iniciativas, acuerdos y maestros sin vínculos.
8. **Ciclos acoplados.** La especificación indica que iniciativa y oportunidad no están acopladas, pero la conversión pasa la iniciativa a Completada.
9. **Desactivar una LoB.** El código también bloquea por iniciativas, mientras que el texto de la UI menciona solo towers y oportunidades.
10. **Categoría por defecto de las iniciativas.** Es «Prospección externa» en la UI y «Otros» en el servidor (vía API).
11. **Límite de intentos en memoria.** Se reinicia con cada arranque de la máquina y no se comparte entre instancias.
12. **Ruta oculta `proposals`.** «Propuestas / Estimaciones» muestra una lista estática vacía. Es funcionalidad residual.
13. **Elementos sin acción.**
    - El menú «⋯» de la cabecera de las columnas Kanban no tiene acción asociada.
    - El atajo ⌘K que sugiere la búsqueda global no se ha podido verificar.
14. **Catálogo inicial de servicios.** QA Automation, API Testing, etc. figuran en la especificación de referencia. No se ha verificado que el seed los cree; el seed solo carga actividades, formación, plan, NAQ y certificaciones.
15. **Transiciones de estado.** Los estados de proyectos, cartera NAQ y objetivos se eligen libremente en un desplegable. No hay validación de transiciones; los diagramas muestran el flujo habitual.
16. **Informe de Servicios.** Cuenta vínculos de registros archivados y de cualquier ejercicio, a diferencia del resto de informes, que excluyen los archivados.
17. **Cursos fuera del catálogo.** El informe de Formación cuenta como «Cursos» toda fila del plan escrita en texto libre, porque una certificación oficial siempre viene del catálogo. Si alguien escribe una certificación a mano, aparece en Cursos. Conviene seleccionar siempre las certificaciones del catálogo.
18. **Alcance de la pestaña Certificaciones (resuelto en 2.7.0).** Hasta la versión 2.6.1 la pestaña Formación del informe solo mostraba las filas del plan de formación que eran certificaciones, sin las certificaciones por talento, por lo que podía mostrar muy pocas filas. Desde la 2.7.0 la pestaña se llama Certificaciones e incluye todas las certificaciones por talento y las del plan, con una sola fila por talento y certificación cuando coinciden (ver 7.3). Se añade la pestaña Certificaciones y cursos con ambas juntas. Las cifras son mayores que en versiones anteriores.
19. **Informe mensual en blanco (resuelto en 2.6.0).** Al abrir Informes > Informe mensual la aplicación quedaba en blanco: la vista usaba una función de navegación que no existía y el error no se contenía. Se ha corregido y los fallos de un informe ahora muestran un aviso sin bloquear la aplicación.
