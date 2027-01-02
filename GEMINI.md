# Reglas de Arquitectura y Diseño — MiniSistema

## Arquitectura Central (Unidad de Negocios)

- **Panel Maestro Único**: `www.minisistema.com.ar/sistema` con el usuario Administrador General (`@danielg`) es el **panel de administración general** de toda la unidad de negocios (todo lo diseñado y todo lo que se diseñe de ahora en más: aplicaciones, páginas web, sistemas, PWAs y servicios).
- **MiniSistema como Fuente Única de Verdad**: **MiniSistema** es el núcleo padre. **Casa Nueva ERP** (`cn.com.ar`) y **PaseoAlberdi.ar** (`paseoalberdi.ar`) pasan a ser instancias/hijos del ecosistema MiniSistema para evitar desarrollos duplicados.
- **Diseño en 3 Capas para cada nuevo producto o servicio**:
  1. **SuperAdmin (`@danielg`)**: alta de cliente/comercio, asignación de módulos, planes/precios/cobros, suspensión y control.
  2. **Panel de Administración del Cliente (`/sistema`)**: gestión operativa del producto con tarjetas uniformes y permisos por módulo/submódulo.
  3. **Cara Pública (Web / Portal / PWA)**: Opción 1 (dominio y marca propia) u Opción 2 (subruta en MiniSistema), configurable desde el panel.
- **Multi-Tenant desde el día 1**: Toda nueva funcionalidad debe aislar datos, archivos y configuraciones por `tenant` (en Supabase/Storage). Si un servicio específico conviene desplegarlo en un repositorio/proyecto Vercel separado por rendimiento o escala, debe igualmente integrarse por API/base de datos para administrarse desde MiniSistema.
- **Registro Obligatorio de Todo Módulo/Submódulo en el Organigrama del Administrador General**: Todo módulo o submódulo nuevo **DEBE** registrarse desde el día 1 según su naturaleza:
  1. **Módulos comerciales** (vendibles a comercios/clientes): registrar en `ALL_ERP_MODULE_KEYS` y `ERP_COMMERCIAL_MODULES` en `src/lib/erp/types.ts` (aparecen automáticamente en **Habilitar Nuevo Sistema**, Presupuestos, **Comercios Habilitados** y en el organigrama de **Nuevo Usuario / Editar Usuario**).
  2. **Módulos internos / no comercializables** (como **Mega Sistemas** y desarrollos internos de **MiniSistemas a Medida**): registrar en `ALL_ERP_MODULE_KEYS` y `NON_COMMERCIAL_ADMIN_MODULES` en `src/lib/erp/types.ts` (NO aparecen en el árbol comercial de **Habilitar Nuevo Sistema**, pero SÍ aparecen automáticamente en el organigrama de **Nuevo Usuario / Editar Usuario** dentro del Administrador General `@danielg` para delegar ingreso puntual a usuarios determinados).
  3. **Permisos de usuario en cliente (`app.js`)**: registrar también en `ALL_SYSTEM_MODULES` en `public/sistema/assets/js/app.js` (marcando `adminOnlyBase: true` si es interno/no comercializable para que no se muestre a administradores de comercios clientes).
  4. **Carga condicional y control de acceso unificado**: incluir la carga del script en `src/lib/erp/render-erp-app.ts` y validar acceso mediante `await canSessionAccessTenantModuleAsync(session, tenant, [...])` en el backend handler (`src/lib/erp/supabase-server.ts`) y `window.__MS_HAS_MODULE_ACCESS__(modKey, subKey)` en el frontend (nunca hardcodear solo `@danielg` si el módulo debe poder delegarse a usuarios desde el Administrador General).
- **Sincronización Obligatoria de Todo Cambio en Módulos/Submódulos con Presupuestos y Gestión de Módulos del Administrador General**:
  - Todo cambio estructural, de nombre, jerarquía, alta, baja o reubicación de módulos o submódulos (por ejemplo mover un módulo adentro de otro, renombrar un módulo o agregar/quitar submódulos) **DEBE sincronizarse en el mismo entregable** con:
    1. **Módulos y Precios** (`ERP_COMMERCIAL_MODULES` en `src/lib/erp/types.ts` y migración/normalización de precios sin pérdida en `normalizePricingConfigWithSubmodules` en `src/lib/erp/tenant-service.ts`),
    2. **Presupuestos** (árbol de selección y cálculo mensual en Administrador General),
    3. **Gestión de Módulos / Sistemas Habilitados / Habilitar Nuevo Sistema** (`superadmin-panel.js` y `tenant-service.ts`), y
    4. **Organigrama de Permisos de Usuarios** (`getUserPermissionModulesCatalog` en `src/lib/erp/types.ts`, `ALL_SYSTEM_MODULES` en `public/sistema/assets/js/app.js` y atajos de selección rápida en `superadmin-panel.js`), preservando siempre compatibilidad retroactiva con claves ya guardadas en base de datos.
- **Permisos Denegados por Defecto en Nuevos Módulos/Submódulos (Solo el Administrador General Habilita)**:
  - Ningún módulo o submódulo nuevo puede otorgar acceso automático, implícito ni heredado a usuarios existentes (salvo al **Administrador General** `@danielg` en el panel maestro).
  - **Prohibido** usar atajos o fallbacks que expandan permisos automáticamente a submódulos nuevos —como verificar `allowed.has(moduloPadre)` en tarjetas de submódulos específicos (ej. `juegos-card-convenio-negro11`), o inyectar claves nuevas dentro de `expandTenantModuleKeys` / reglas de herencia implícita—: el acceso debe evaluarse siempre por la clave exacta del submódulo (`modKey:subKey`) asignada explícitamente en el **Árbol de Permisos de Usuarios** tras ser admitida por el Administrador General.
  - Toda **alta, modificación, cambio de ubicación o eliminación** de un módulo o submódulo debe quedar registrada de manera idéntica y simultánea en el **Administrador General de MiniSistema** (`ERP_COMMERCIAL_MODULES` / `NON_COMMERCIAL_ADMIN_MODULES`, Módulos y Precios, Presupuestos, Gestión de Módulos / Comercios Habilitados) y en el **Árbol de Permisos de Usuarios** (`getUserPermissionModulesCatalog`, `ALL_SYSTEM_MODULES` en `app.js` y `superadmin-panel.js`), removiendo también cualquier nodo o tarjeta obsoleta cuando se elimina o reubica.
- **Promoción Automática al Raíz cuando `MiniSistemas a Medida` Tiene un Único Submódulo Habilitado**:
  - Cuando un comercio o usuario tenga habilitado **exactamente 1 submódulo** dentro de `minisistema_medida` (ej. únicamente `minisistema_medida:plan_devocional` en `plandevocional.com.ar`, o cualquier futuro desarrollo a medida individual), **NO mostrar el módulo contenedor `MiniSistemas a Medida`** en la pantalla principal (`/sistema`) ni en el indicador/breadcrumb superior.
  - En su lugar, **promover automáticamente ese único submódulo al raíz** (tarjeta `.module-card` uniforme con su ícono y título propio, abriendo directo su vista operativa, y con el botón `← Atrás` / `← Volver a Pantalla Principal` regresando directo al inicio sin pantalla intermedia).
  - Cuando el usuario tenga **2 o más** submódulos habilitados dentro de `minisistema_medida` (ej. `@danielg` en el panel maestro o un cliente con varios desarrollos a medida), se mantiene el módulo contenedor `MiniSistemas a Medida` con sus submódulos adentro. Esta regla aplica obligatoriamente a todas las implementaciones futuras de `MiniSistemas a Medida`.
- **Aislamiento Estricto de Ayuda, Manual del Usuario, Atajos, IA y Reporte de Mejoras por Módulos Habilitados**:
  - Todo el contenido de **Ayuda** (**Manual del Usuario**, **Bitácora de Actualizaciones**, **PDF descargable**, **chips de consultas rápidas**, **placeholders**, **Asistente IA**, **Atajos de Teclado** y **selector de módulos de Reporte de Mejoras**) debe reflejar **EXCLUSIVAMENTE** los módulos y submódulos habilitados para el usuario/comercio activo.
  - **Prohibición absoluta de filtración entre instancias o funciones internas**: nunca mostrar a comercios clientes mejoras internas de MiniSistema (SuperAdmin, cobranzas, generación de links de Mercado Pago, webhooks, credenciales API, módulos de supermercado/cajas/Club Fidel no contratados ni otros desarrollos a medida hermanos), ni exponer al usuario `@danielg` (`Administrador General`) en selectores de Manual de Usuario de comercios clientes.
  - Cada módulo o submódulo nuevo (incluyendo desarrollos de `MiniSistemas a Medida` como `Plan Devocional`) debe incorporar su documentación acotada en el catálogo del Manual; si el submódulo único se promueve al raíz, también debe figurar con su nombre propio (sin mencionar `MiniSistemas a Medida`) en el Manual, PDF, IA y Reporte de Mejoras.
- **Sesión Abierta por Dispositivo (`Windows`, `Android` e `iOS`)**:
  - Todos los usuarios actuales y futuros del ecosistema MiniSistema y sus comercios/instancias hijas pueden mantener **una sesión abierta simultánea por plataforma de dispositivo** (`Windows`/escritorio, `Android` e `iOS`), sin que el acceso desde una plataforma cierre la sesión activa en las otras.
  - Se mantiene la sesión única activa por plataforma: un nuevo inicio de sesión en el mismo tipo de dispositivo reemplaza únicamente la sesión anterior de esa plataforma.

## Tarjetas de Módulos y Submódulos (`.modules-grid` / `.module-card`)

- **Tamaño siempre uniforme**: Todos los módulos y submódulos deben tener **siempre el mismo tamaño** en todos los diseños y pantallas que hagamos, salvo directiva explícita en contrario.
  - Usar siempre el contenedor `.modules-grid` (`grid-template-columns: repeat(auto-fill, minmax(270px, 1fr))`, `grid-auto-rows: 1fr`, `align-items: stretch`) y tarjetas `.module-card` con `min-height: 158px` y `height: 100%`.
  - No agregar contenido extra que altere la altura o proporciones de unas tarjetas respecto de otras.
- **Sin sobretítulos / badges / pills en las tarjetas de módulos**: No colocar etiquetas superiores ni contadores pill (por ejemplo `0 turnos`, `0 evol.`, `CMS + USERS`, `ACTIVO`, etc.) dentro de las tarjetas de navegación de módulos o submódulos.
- **Sin descripciones en las tarjetas de módulos**: No incluir párrafos descriptivos (`<p>`) debajo del título `<h3>` en las tarjetas de módulos o submódulos.
- **Orden obligatorio al final de la Pantalla Principal (`Mesa de Ayuda` siempre último; `CRM`, `Perfil de Usuario` y `Fondo Claro / Fondo Oscuro` dentro de `Mesa de Ayuda`)**:
  - En `#sec-inicio .modules-grid`, **Mesa de Ayuda** (`[data-module-key="ayuda"]`, que aloja dentro de `#sec-menu-ayuda` a `Atajos`, `Manual del Usuario`, `Reporte de Mejoras`, `CRM`, `Perfil de Usuario` y `Fondo Claro / Fondo Oscuro`) debe ser **siempre el último módulo** visible de la grilla.
  - **Prohibido usar `grid.appendChild(card)` sin ancla al inyectar módulos dinámicos por JS** (ej. `gastronomia-module.js`, `academias-module.js`, `servicios-module.js`, o cualquier módulo futuro): toda tarjeta nueva debe insertarse con `grid.insertBefore(card, anchor)` tomando como ancla `grid.querySelector('[data-module-key="ayuda"]')`, y el cierre del render de `#sec-inicio` debe reubicar `Mesa de Ayuda` al final si algún script la desplazó.
- **Estructura canónica**: Cada tarjeta de módulo/submódulo lleva únicamente el ícono SVG monocromático dentro de `.module-icon` y su título en `<h3>`:
  ```html
  <article class="module-card" role="button" tabindex="0">
    <div class="module-icon" aria-hidden="true">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">...</svg>
    </div>
    <h3>Nombre del Módulo</h3>
  </article>
  ```

## Principio Estético Innegociable: Prolijidad y "Menos es Más"

Estas reglas aplican **sin excepción** a toda pantalla, componente, modal, tabla, formulario, comprobante o aplicación nueva o existente:

1. **"Menos es Más" (Cero Sobreabundancia de Información)**:
   - Prohibido llenar pantallas, tarjetas, tablas, encabezados o modales con párrafos explicativos, subtítulos obvios, leyendas técnicas, badges decorativos, pills innecesarios o textos redundantes que nadie pidió.
   - Si el título o el control ya comunica su función, **no agregar texto extra debajo ni al costado**. Las explicaciones extensas pertenecen exclusivamente a la sección *Ayuda*, nunca a la pantalla operativa.
   - Ante la duda entre agregar un elemento informativo más o dejar la interfaz limpia y despejada, **elegir siempre la interfaz limpia**.

2. **Uniformidad Milimétrica de Tamaños y Alineación**:
   - Botones hermanos en tablas, barras de acciones o modales (ej. `Editar` y `Duplicar`, `Cancelar` y `Aceptar`) deben tener **exactamente el mismo alto, ancho, tipografía y bordes**, tanto cuando se ven en fila como cuando se apilan verticalmente.
   - Inputs, selects y botones de una misma fila o barra de filtros deben compartir exactamente la misma altura y alineación vertical.
   - Reutilizar siempre los componentes y clases canónicas ya aprobados del sistema antes de crear variantes nuevas o estilos inline dispares.

3. **Respeto Estricto por la Paleta de Colores e Identidad Visual**:
   - No inventar colores fuera del sistema de diseño ni combinar paletas disonantes:
     - **MiniSistema (Base y Opción 2)**: paleta institucional (`#112D3A`, `#56D7A1`, neutros limpios) y logotipo oficial de MiniSistema.
     - **Instancias Opción 1 (marca propia, ej. Casa Nueva)**: usar siempre las variables del tema activo (`var(--bg-card)`, `var(--text-primary)`, `var(--gold)`, etc.).
   - **Prohibido usar `window.alert()`, `window.confirm()` o `window.prompt()` nativos del navegador**: toda ventana emergente debe respetar la estética, colores y logotipo del sistema correspondiente.

4. **Revisión de Prolijidad e Integridad Antes de Entregar**:
   - Antes de finalizar cualquier cambio visual: auditar tamaños, alineaciones, colores y podar todo texto/badge superfluo.
   - Antes de finalizar cualquier cambio de base de datos, cajas o permisos: verificar impacto cruzado en `MiniSistema`, `Casa Nueva`, `Paseo Alberdi` y comercios hijos, prohibiendo fallbacks silenciosos que oculten errores o muestren datos desactualizados.

5. **Correos Electrónicos Siempre en Minúsculas**:
   - Todo campo de correo electrónico en formularios, tablas, comprobantes, APIs y base de datos debe normalizarse y mostrarse siempre en minúsculas (`trim().toLowerCase()`), nunca con `.toUpperCase()` ni `text-transform: uppercase`.

6. **Bordes Redondeados Obligatorios en Todo Rectángulo**:
   - Todo elemento rectangular de interfaz (`button`, `input`, `select`, `textarea`, tarjetas, contenedores, modales y badges) debe llevar **siempre bordes redondeados** coherentes con las variables canónicas del sistema (`var(--radius-sm)` / `var(--radius-md)` / `var(--radius-lg)`).
   - Prohibido dejar botones o cajas como rectángulos perfectos de 90° (`border-radius: 0`) o con estilo nativo cuadrado del navegador; usar siempre clases canónicas reales (`.btn-primary`, `.btn-secondary`, `.form-input`, `.form-select`, `.kpi-box`, etc.) y nunca referenciar clases CSS inexistentes.

7. **Cifras e Importes Siempre con Puntos de Miles (`es-AR`)**:
   - Toda cifra monetaria o numérica de 4 o más dígitos (en tablas, KPIs, comprobantes, modales y **campos de entrada de importes**) debe mostrarse y escribirse en vivo con **separador de miles con punto (`.`) y decimales con coma (`,`)** (ej. `1.150.000` o `1.150.000,00`, nunca `1150000`).
   - En formularios de importes, usar `<input type="text" inputmode="decimal" autocomplete="off">` con formateo en vivo con puntos de miles (`formatPeMoneyLiveInput` / `parsePeMoney` / `formatArs`) en lugar de `<input type="number">` sin separadores.

8. **Jerarquía Visual Obligatoria: Botones de Comando Siempre Más Oscuros que los Campos a Completar**:
   - **Botones de comando (`.btn-primary`, `.btn-secondary`, `.btn-page`, `.btn-back-home`, `.ms-sa-btn--outline` y botones secundarios/outline de módulos JS)**: deben tener siempre un fondo sólido/acentuado más oscuro y con mayor peso visual que cualquier campo editable (en Casa Nueva al estilo champagne relleno de `⚡ Cargar todos los faltantes`, `+ Nuevo Artículo` y `📋 Duplicar Artículo`; en MiniSistema y marcas propias respetando su paleta institucional `#112D3A` / `#56D7A1` o variables de marca). Prohibido dejar botones de comando con fondo blanco o piedra pálida (`#ffffff`, `#faf8f2`, `#f5f2ea`, `#f8fafc`) indistinguibles de un input.
   - **Campos a completar y filtros (`.form-input`, `.form-select`, `textarea`, `.ms-sa-input`, `.ms-sa-select` y equivalentes de módulos)**: siempre claramente separados de los botones de comando — en modo claro con superficie neutra clara (`#ffffff` dentro de paneles/fieldsets sombreados como `.erp-fieldset`, o neutro suave `#f4f1ea`/`#f6f8fa` sobre tarjetas blancas como en la barra de filtros del Catálogo de Artículos), y en modo oscuro con pozo de entrada oscuro sobrio claramente distinto del botón de comando.

## Despliegue Automático a Producción

- **Subir a producción sin preguntar**: Una vez completado y verificado cada cambio en MiniSistema (`node --check` en scripts modificados y `npm run build` sin errores), ejecutar directamente `git add`, `git commit`, `git push origin main` y verificar en Vercel que el deployment pase a estado `READY` (sin errores de alias) antes de dar la tarea por terminada.
- No detenerse a preguntar si se desea subir a producción, salvo instrucción explícita en contrario del usuario o falla de compilación/validación.

## Entorno Local (Ruta del Repositorio)

- **Ruta real del proyecto en Windows**: `C:\Users\Usuario\Documents\MiniSistema` (sin `\Desktop`).
- No abrir ni configurar el workspace como `C:\Users\Usuario\Desktop\Documents\MiniSistema`, ya que ese directorio no existe e impide ejecutar comandos de terminal (`node`, `tsc`, `git`).
