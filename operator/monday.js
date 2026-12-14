/* Monday morning panel controller (Neon, IS50).
 * Consumes GET /api/monday (read-only), reuses RushProofMondayCharts + shell.js,
 * supports 4 locales via local dictionary (without editing messages.js),
 * keeps conditional shelf-life gains labeled as simulation, and never releases orders. */
(function () {
  "use strict";

  const REQUEST_TIMEOUT_MS = 8000;
  const DESKTOP_BREAKPOINT_PX = 960;
  const page = globalThis.document;
  if (!page) return;

  const LOCAL_COPY = Object.freeze({
    en: Object.freeze({
      docTitle: "Monday Panel — RushProof",
      skipLink: "Skip to Monday panel",
      pageTitle: "Monday morning panel",
      metaTemplate: "Read-only SCO snapshot · As of {date}",
      metaNoDate: "Read-only SCO snapshot.",
      simPill: "Simulation: +{recoverable} baskets if arriving lots have {days}+ days shelf life (to confirm)",
      loadingTitle: "Loading Monday panel…",
      loadingDetail: "Checking open baskets, incoming shipments, and expiry limits.",
      emptyTitle: "No open baskets in this snapshot",
      emptyDetail: "There are no held baskets to review right now. You can inspect the order queue or return to triage.",
      errorTitle: "Monday panel is unavailable",
      errorDetail: "Could not load the snapshot right now. No figures were substituted. Try again or open the order queue.",
      retryBtn: "Try again",
      fallbackQueue: "Open order queue",
      actionsHeading: "What to do today",
      readonlyBadge: "Read-only · hold preserved",
      moreActions: "More actions ({count})",
      openCase: "Open guided case",
      deliveryShort: "Delivery {id}",
      deliveryFrom: "{supplier} · {skus} · arrives {date}",
      deliveryFromRef: "{supplier} · shipment {id} · {skus} · arrives {date}",
      basketLine: "Basket {id}",
      sameDelivery: "Other baskets waiting on this delivery ({count})",
      briefAria: "Monday first-action summary",
      briefLabelShipment: "Supplier & shipment",
      briefLabelBaskets: "Linked baskets",
      briefLabelExpiry: "Lot expiry",
      briefBasketsSaved: "{basket} · Simulation: up to {count} baskets (pending confirmation)",
      briefBasketsWaiting: "{basket} · {count} baskets use this shipment in the simulation",
      briefBasketsWaitingNoId: "{count} baskets use this shipment in the simulation",
      briefBasketsSameDelivery: "{basket} + {extra} more on this delivery (simulation, pending confirmation)",
      briefBasketSingle: "{basket} (simulation, pending confirmation)",
      briefExpiryVerified: "Verified lot expiry: {date}",
      briefExpiryRequired: "Require expiry after {date}. Confirm the lot at receiving.",
      briefExpiryCheck: "Not in shipment record — confirm lot and expiry with supplier or at receiving (open guided case).",
      openQueue: "Open order queue",
      openHumidity: "Check warehouse humidity",
      primaryFallbackTitle: "Review held baskets before dispatch",
      primaryFallbackCopy: "No ranked action was returned for this snapshot. Open the order queue to inspect held baskets.",
      actionKindConfirmLot: "Confirm arriving lot and shelf life",
      actionKindExpedite: "Check incoming shipment timing",
      actionKindNotify: "Review baskets without inbound recovery",
      actionKindHumidity: "Check indoor humidity sensor",
      actionBasketsSaved: "Simulation: up to {count} baskets (pending supplier confirmation)",
      wfHeading: "Basket waterfall",
      wfBrief: "{served} complete today · {blocked} held",
      inboundHeading: "Incoming shipments",
      inboundBrief: "{count} shipments tracked",
      partsHeading: "Critical parts",
      partsBrief: "{sku} short from {date}",
      partsBriefCovered: "{sku} covered",
      cliffHeading: "Expiry cliff",
      cliffBrief: "{units} units ineligible today",
      whatifHeading: "What-if simulation",
      whatifBrief: "Conditional on lot shelf life",
      whatifDisclaimer: "Simulated gains only: baskets stay on hold until receiving verifies lot, quantity, and expiry.",
      whatifShelfLabel: "Assumed shelf life of arriving lots",
      whatifShelfCaption: "baskets on time if arriving lots have {value} {unit} (simulation)",
      whatifDelayLabel: "Supplier arrival delay",
      whatifDelayCaption: "baskets on time with {value} {unit} delay (simulation)",
      unitDays: "days",
      customersHeading: "Customers at risk",
      customersBrief: "{count} orders at risk",
      customersBriefCompare: "{count} orders at risk · simulate protecting promises",
      customersPrev: "Previous",
      customersNext: "Next",
      customersRange: "Orders {from} to {to} of {total}",
      customersPagesLabel: "Pages of orders at risk",
      customerDue: "Due {date}",
      causeExpiry: "Held by expiry",
      causeNoStock: "Held by insufficient stock",
      causeCompetition: "Held by competition",
      causeLateInbound: "Depends on incoming shipment",
      projJump: "First pending order after arrivals",
      projSummary: "Why still held (simulation)",
      projNote: "Hypothetical {days}-day inbound expiry; not confirmed and no recovery promised.",
      projGroupSupply: "Not enough eligible supply: {skus}",
      projGroupProtected: "Used by earlier stock holds: {skus}",
      projGroupCompetition: "Lost to other simulated orders: {skus}",
      projExposure: "Same {served} projected orders. Of the {original} already covered by stock, {ref} depend on arriving shipments in joint FEFO and {guarded} with stock holds kept. Hypothetical {days}-day expiry. Dependence does not mean delay.",
      provSummary: "Data sources",
      provNote: "See where the data comes from and how RushProof calculates the results.",
      provCoverageTerm: "Coverage & expiry",
      provCoverageDesc: "RushProof uses the SCO inventory snapshot and applies FEFO to whole baskets. Units at risk are projected from the lots left in stock.",
      provInboundTerm: "Announced shipments",
      provInboundDesc: "In-transit shipment and purchase-order records from the SCO snapshot; arriving lot expiry is simulated and unconfirmed until physical receiving.",
      provSimTerm: "What-if & group simulations",
      provSimDesc: "Conditional model scenarios over the same snapshot; no physical stock is moved or re-allocated and orders stay on hold.",
      provNativeTerm: "Local SCO checks",
      provNativeDesc: "Supplier punctuality KPIs, stock lot recheck, and regional weather advisory run as separate local SCO checks (no live indoor sensor).",
    }),
    "pt-BR": Object.freeze({
      docTitle: "Painel da segunda-feira — RushProof",
      skipLink: "Ir para o painel da segunda-feira",
      pageTitle: "Painel da segunda-feira",
      metaTemplate: "Snapshot SCO somente leitura · Base {date}",
      metaNoDate: "Snapshot SCO somente leitura.",
      simPill: "Simulação: +{recoverable} cestas se os lotes chegarem com {days}+ dias de validade (a confirmar)",
      loadingTitle: "Carregando painel da segunda-feira…",
      loadingDetail: "Conferindo cestas abertas, remessas a caminho e limites de validade.",
      emptyTitle: "Nenhuma cesta aberta neste snapshot",
      emptyDetail: "Não há cestas retidas para revisar agora. Você pode abrir a fila de pedidos ou voltar à triagem.",
      errorTitle: "Painel da segunda-feira indisponível",
      errorDetail: "Não foi possível carregar o snapshot agora. Nenhum número foi substituído. Tente novamente ou abra a fila.",
      retryBtn: "Tentar novamente",
      fallbackQueue: "Abrir fila de pedidos",
      actionsHeading: "O que fazer hoje",
      readonlyBadge: "Somente leitura · retenção mantida",
      moreActions: "Mais ações ({count})",
      openCase: "Abrir caso guiado",
      deliveryShort: "Entrega {id}",
      deliveryFrom: "{supplier} · {skus} · chega {date}",
      deliveryFromRef: "{supplier} · remessa {id} · {skus} · chega {date}",
      basketLine: "Cesta {id}",
      sameDelivery: "Outras cestas desta entrega ({count})",
      briefAria: "Resumo da primeira ação de segunda-feira",
      briefLabelShipment: "Fornecedor e remessa",
      briefLabelBaskets: "Cestas vinculadas",
      briefLabelExpiry: "Validade do lote",
      briefBasketsSaved: "{basket} · Simulação: até {count} cestas (aguardando confirmação)",
      briefBasketsWaiting: "{basket} · {count} cestas usam esta remessa na simulação",
      briefBasketsWaitingNoId: "{count} cestas usam esta remessa na simulação",
      briefBasketsSameDelivery: "{basket} + {extra} nesta entrega (simulação, aguardando confirmação)",
      briefBasketSingle: "{basket} (simulação, aguardando confirmação)",
      briefExpiryVerified: "Validade verificada do lote: {date}",
      briefExpiryRequired: "Exigir validade após {date}. Confirme o lote no recebimento.",
      briefExpiryCheck: "Não consta na remessa — confirme lote e validade com o fornecedor ou no recebimento (abra o caso guiado).",
      openQueue: "Abrir fila de pedidos",
      openHumidity: "Conferir umidade do armazém",
      primaryFallbackTitle: "Revisar cestas retidas antes da expedição",
      primaryFallbackCopy: "Nenhuma ação ranqueada veio neste snapshot. Abra a fila de pedidos para inspecionar as cestas retidas.",
      actionKindConfirmLot: "Confirmar lote e validade na chegada",
      actionKindExpedite: "Conferir prazo da remessa em trânsito",
      actionKindNotify: "Revisar cestas sem recuperação por remessa",
      actionKindHumidity: "Conferir sensor interno de umidade",
      actionBasketsSaved: "Simulação: até {count} cestas (depende de confirmação do fornecedor)",
      wfHeading: "Cascata de cestas",
      wfBrief: "{served} completas hoje · {blocked} retidas",
      wfOneComplete: "{served} completa hoje · {blocked} retidas",
      wfOneHeld: "{served} completas hoje · {blocked} retida",
      wfOneEach: "{served} completa hoje · {blocked} retida",
      inboundHeading: "Remessas a caminho",
      inboundBrief: "{count} remessas acompanhadas",
      partsHeading: "Peças críticas",
      partsBrief: "{sku} em falta a partir de {date}",
      partsBriefCovered: "{sku} coberta",
      cliffHeading: "Penhasco de validade",
      cliffBrief: "{units} unidades inelegíveis hoje",
      whatifHeading: "Simulação “E se…”",
      whatifBrief: "Condicionada à validade do lote",
      whatifDisclaimer: "Apenas simulação: as cestas seguem retidas até o recebimento confirmar lote, quantidade e validade.",
      whatifShelfLabel: "Validade assumida dos lotes que chegam",
      whatifShelfCaption: "cestas no prazo se os lotes tiverem {value} {unit} (simulação)",
      whatifDelayLabel: "Atraso na chegada do fornecedor",
      whatifDelayCaption: "cestas no prazo com {value} {unit} de atraso (simulação)",
      unitDays: "dias",
      customersHeading: "Clientes em risco",
      customersBrief: "{count} pedidos em risco",
      customersBriefCompare: "{count} pedidos em risco · simule proteger promessas",
      customersPrev: "Anterior",
      customersNext: "Próxima",
      customersRange: "Pedidos {from} a {to} de {total}",
      customersPagesLabel: "Páginas de pedidos em risco",
      customerDue: "Envio até {date}",
      causeExpiry: "Retida por validade",
      causeNoStock: "Retida por falta de estoque",
      causeCompetition: "Retida por disputa",
      causeLateInbound: "Depende de remessa a caminho",
      projJump: "Primeira pendência após as chegadas",
      projSummary: "Por que segue retida (simulação)",
      projNote: "Validade hipotética de {days} dias na chegada; não confirmada e sem promessa de recuperação.",
      projGroupSupply: "Sem oferta elegível suficiente: {skus}",
      projGroupProtected: "Consumido por reservas de estoque: {skus}",
      projGroupCompetition: "Disputado por outros pedidos na simulação: {skus}",
      projExposure: "Mesmos {served} pedidos projetados. Dos {original} já cobertos pelo estoque, {ref} passam a depender de chegadas no FEFO conjunto e {guarded} com reservas mantidas. Validade hipotética de {days} dias. Dependência não significa atraso.",
      provSummary: "Fontes de dados",
      provNote: "Veja quais dados vieram do SCO e como o RushProof calculou os resultados.",
      provCoverageTerm: "Cobertura e validade",
      provCoverageDesc: "O RushProof usa a base de estoque do SCO e aplica FEFO a cestas completas. O risco é calculado sobre os lotes que sobram.",
      provInboundTerm: "Remessas anunciadas",
      provInboundDesc: "Registros de remessas em trânsito e pedidos de compra do snapshot SCO; a validade do lote na chegada é simulada e não confirmada até o recebimento físico.",
      provSimTerm: "Simulações “E se…” e grupos",
      provSimDesc: "Cenários condicionais do modelo sobre o mesmo snapshot; nenhum estoque físico é movido ou remanejado e os pedidos seguem retidos.",
      provNativeTerm: "Verificações locais no SCO",
      provNativeDesc: "Indicadores de pontualidade de fornecedores, conferência de lote em estoque e alerta regional de umidade rodam como verificações locais separadas no SCO (sem sensor interno).",
    }),
    es: Object.freeze({
      docTitle: "Panel del lunes — RushProof",
      skipLink: "Ir al panel del lunes",
      pageTitle: "Panel del lunes",
      metaTemplate: "Instantánea SCO de solo lectura · Fecha {date}",
      metaNoDate: "Instantánea SCO de solo lectura.",
      simPill: "Simulación: +{recoverable} cestas si los lotes llegan con {days}+ días de vida útil (por confirmar)",
      loadingTitle: "Cargando panel del lunes…",
      loadingDetail: "Revisando cestas abiertas, envíos entrantes y límites de caducidad.",
      emptyTitle: "No hay cestas abiertas en esta instantánea",
      emptyDetail: "No hay cestas retenidas para revisar ahora. Puede abrir la cola de pedidos o volver al triaje.",
      errorTitle: "Panel del lunes no disponible",
      errorDetail: "No se pudo cargar la instantánea ahora. No se sustituyó ningún dato. Intente de nuevo o abra la cola.",
      retryBtn: "Intentar de nuevo",
      fallbackQueue: "Abrir cola de pedidos",
      actionsHeading: "Qué hacer hoy",
      readonlyBadge: "Solo lectura · retención conservada",
      moreActions: "Más acciones ({count})",
      openCase: "Abrir caso guiado",
      deliveryShort: "Entrega {id}",
      deliveryFrom: "{supplier} · {skus} · llega {date}",
      deliveryFromRef: "{supplier} · envío {id} · {skus} · llega {date}",
      basketLine: "Cesta {id}",
      sameDelivery: "Otras cestas de esta entrega ({count})",
      briefAria: "Resumen de la primera acción del lunes",
      briefLabelShipment: "Proveedor y envío",
      briefLabelBaskets: "Cestas vinculadas",
      briefLabelExpiry: "Caducidad del lote",
      briefBasketsSaved: "{basket} · Simulación: hasta {count} cestas (pendiente de confirmación)",
      briefBasketsWaiting: "{basket} · {count} cestas usan este envío en la simulación",
      briefBasketsWaitingNoId: "{count} cestas usan este envío en la simulación",
      briefBasketsSameDelivery: "{basket} + {extra} en esta entrega (simulación, pendiente de confirmación)",
      briefBasketSingle: "{basket} (simulación, pendiente de confirmación)",
      briefExpiryVerified: "Caducidad verificada del lote: {date}",
      briefExpiryRequired: "Exigir una caducidad posterior al {date}. Confirme el lote al recibirlo.",
      briefExpiryCheck: "No consta en el envío — confirme lote y caducidad con el proveedor o en recepción (abra el caso guiado).",
      openQueue: "Abrir cola de pedidos",
      openHumidity: "Revisar humedad del almacén",
      primaryFallbackTitle: "Revisar cestas retenidas antes del despacho",
      primaryFallbackCopy: "No se devolvió ninguna acción priorizada. Abra la cola de pedidos para revisar las cestas retenidas.",
      actionKindConfirmLot: "Confirmar lote y caducidad al llegar",
      actionKindExpedite: "Revisar plazo del envío en tránsito",
      actionKindNotify: "Revisar cestas sin recuperación entrante",
      actionKindHumidity: "Revisar el sensor interno de humedad",
      actionBasketsSaved: "Simulación: hasta {count} cestas (pendiente de confirmación del proveedor)",
      wfHeading: "Cascada de cestas",
      wfBrief: "{served} completas hoy · {blocked} retenidas",
      wfOneComplete: "{served} completa hoy · {blocked} retenidas",
      wfOneHeld: "{served} completas hoy · {blocked} retenida",
      wfOneEach: "{served} completa hoy · {blocked} retenida",
      inboundHeading: "Envíos entrantes",
      inboundBrief: "{count} envíos seguidos",
      partsHeading: "Piezas críticas",
      partsBrief: "{sku} en falta desde {date}",
      partsBriefCovered: "{sku} cubierta",
      cliffHeading: "Caída por caducidad",
      cliffBrief: "{units} unidades no aptas hoy",
      whatifHeading: "Simulación “Qué pasa si…”",
      whatifBrief: "Condicionada a la vida útil del lote",
      whatifDisclaimer: "Solo simulación: las cestas siguen retenidas hasta confirmar lote, cantidad y caducidad en recepción.",
      whatifShelfLabel: "Vida útil supuesta de los lotes entrantes",
      whatifShelfCaption: "cestas a tiempo si los lotes tienen {value} {unit} (simulación)",
      whatifDelayLabel: "Retraso del proveedor",
      whatifDelayCaption: "cestas a tiempo con {value} {unit} de retraso (simulación)",
      unitDays: "días",
      customersHeading: "Clientes en riesgo",
      customersBrief: "{count} pedidos en riesgo",
      customersBriefCompare: "{count} pedidos en riesgo · simula proteger compromisos",
      customersPrev: "Anterior",
      customersNext: "Siguiente",
      customersRange: "Pedidos {from} a {to} de {total}",
      customersPagesLabel: "Páginas de pedidos en riesgo",
      customerDue: "Envío hasta {date}",
      causeExpiry: "Retenida por caducidad",
      causeNoStock: "Retenida por falta de existencias",
      causeCompetition: "Retenida por disputa",
      causeLateInbound: "Depende de envío entrante",
      projJump: "Primer pedido pendiente tras las llegadas",
      projSummary: "Por qué sigue retenida (simulación)",
      projNote: "Caducidad hipotética de {days} días al llegar; sin confirmar ni prometer recuperación.",
      projGroupSupply: "Sin oferta elegible suficiente: {skus}",
      projGroupProtected: "Consumido por reservas de existencias: {skus}",
      projGroupCompetition: "Disputado por otros pedidos en la simulación: {skus}",
      projExposure: "Mismos {served} pedidos proyectados. De los {original} ya cubiertos por existencias, {ref} pasan a depender de llegadas en FEFO conjunto y {guarded} con reservas mantenidas. Caducidad hipotética de {days} días. Dependencia no significa retraso.",
      provSummary: "Fuentes de datos",
      provNote: "Consulta qué datos vienen de SCO y cómo RushProof calcula los resultados.",
      provCoverageTerm: "Cobertura y caducidad",
      provCoverageDesc: "RushProof usa la instantánea de existencias de SCO y aplica FEFO a cestas completas. El riesgo se calcula con los lotes sobrantes.",
      provInboundTerm: "Envíos anunciados",
      provInboundDesc: "Registros de envíos en tránsito y órdenes de compra de la instantánea SCO; la caducidad del lote entrante es simulada y no confirmada hasta la recepción física.",
      provSimTerm: "Simulaciones “Qué pasa si…” y grupos",
      provSimDesc: "Escenarios condicionales del modelo sobre la misma instantánea; no se mueve ni reasigna inventario físico y los pedidos siguen retenidos.",
      provNativeTerm: "Comprobaciones locales en SCO",
      provNativeDesc: "Los KPI de puntualidad de proveedores, la comprobación de lote en almacén y el aviso regional de humedad se ejecutan como verificaciones locales separadas en SCO (sin sensor interior).",
    }),
    "zh-Hans": Object.freeze({
      docTitle: "周一运营面板 — RushProof",
      skipLink: "跳到周一运营面板",
      pageTitle: "周一晨间面板",
      metaTemplate: "只读 SCO 快照 · 基准日 {date}",
      metaNoDate: "只读 SCO 快照。",
      simPill: "模拟结果：若到货批次保质期达到 {days}+ 天，可恢复 +{recoverable} 个礼篮（待确认）",
      loadingTitle: "正在加载周一面板…",
      loadingDetail: "正在检查未完成礼篮、在途来货和保质期边界。",
      emptyTitle: "此快照中没有待处理礼篮",
      emptyDetail: "当前没有需要复核的暂扣礼篮。您可以查看订单队列或返回分诊。",
      errorTitle: "周一面板暂不可用",
      errorDetail: "当前无法加载快照，未用固定数字替代。请重试或打开订单队列。",
      retryBtn: "重试",
      fallbackQueue: "打开订单队列",
      actionsHeading: "今日首要操作",
      readonlyBadge: "只读 · 保持暂扣",
      moreActions: "更多操作 ({count})",
      openCase: "打开引导案例",
      deliveryShort: "到货 {id}",
      deliveryFrom: "{supplier} · {skus} · {date} 到货",
      deliveryFromRef: "{supplier} · 货单 {id} · {skus} · {date} 到货",
      basketLine: "礼篮 {id}",
      sameDelivery: "等待此到货的其他礼篮（{count}）",
      briefAria: "周一首要操作摘要",
      briefLabelShipment: "供应商与货单",
      briefLabelBaskets: "关联礼篮",
      briefLabelExpiry: "批次保质期",
      briefBasketsSaved: "{basket} · 模拟：最多 {count} 个礼篮（待确认）",
      briefBasketsWaiting: "{basket} · 模拟中有 {count} 个礼篮使用这批来货",
      briefBasketsWaitingNoId: "模拟中有 {count} 个礼篮使用这批来货",
      briefBasketsSameDelivery: "{basket} 及同批另外 {extra} 个礼篮（模拟，待确认）",
      briefBasketSingle: "{basket}（模拟，待确认）",
      briefExpiryVerified: "已核实批次保质期：{date}",
      briefExpiryRequired: "有效期须晚于 {date}，请在收货时核实批次。",
      briefExpiryCheck: "货单未提供保质期 — 请向供应商或在收货处核实批次与效期（打开引导案例）。",
      openQueue: "打开订单队列",
      openHumidity: "检查仓库湿度",
      primaryFallbackTitle: "发货前复核暂扣礼篮",
      primaryFallbackCopy: "此快照未返回排序操作。请打开订单队列查看暂扣礼篮。",
      actionKindConfirmLot: "确认到货批次和保质期",
      actionKindExpedite: "核查在途来货时间",
      actionKindNotify: "复核无在途来货覆盖的礼篮",
      actionKindHumidity: "检查仓库室内湿度传感器",
      actionBasketsSaved: "模拟：最多 {count} 个礼篮（待供应商确认）",
      wfHeading: "礼篮瀑布图",
      wfBrief: "今日可完成 {served} · 暂扣 {blocked}",
      inboundHeading: "在途来货",
      inboundBrief: "跟踪 {count} 票来货",
      partsHeading: "关键缺口物料",
      partsBrief: "{sku} 自 {date} 起短缺",
      partsBriefCovered: "{sku} 库存充足",
      cliffHeading: "保质期悬崖",
      cliffBrief: "今日已失效 {units} 件",
      whatifHeading: "情景模拟",
      whatifBrief: "以到货保质期为前提",
      whatifDisclaimer: "仅为模拟结果：在收货核实批次、数量和保质期前，所有礼篮保持暂扣。",
      whatifShelfLabel: "到货批次假设保质期",
      whatifShelfCaption: "个礼篮按期完成（假设到货保质期 {value} {unit}，模拟）",
      whatifDelayLabel: "供应商到货延迟",
      whatifDelayCaption: "个礼篮按期完成（延迟 {value} {unit}，模拟）",
      unitDays: "天",
      customersHeading: "风险客户订单",
      customersBrief: "{count} 笔订单有风险",
      customersBriefCompare: "{count} 笔订单有风险 · 模拟优先保障承诺",
      customersPrev: "上一页",
      customersNext: "下一页",
      customersRange: "第 {from} 至 {to} 笔，共 {total} 笔",
      customersPagesLabel: "风险订单分页",
      customerDue: "最晚发货 {date}",
      causeExpiry: "因保质期暂扣",
      causeNoStock: "因库存不足暂扣",
      causeCompetition: "因库存竞争暂扣",
      causeLateInbound: "依赖在途来货",
      projJump: "到货后仍暂扣的首个订单",
      projSummary: "为何仍暂扣（模拟）",
      projNote: "按到货后 {days} 天假设保质期推演；未经确认，不承诺恢复。",
      projGroupSupply: "合格供应不足：{skus}",
      projGroupProtected: "已被既有库存预留占用：{skus}",
      projGroupCompetition: "被模拟中其他订单占用：{skus}",
      projExposure: "模拟覆盖相同的 {served} 笔订单。在已有库存即可满足的 {original} 笔中，联合 FEFO 有 {ref} 笔依赖在途来货，保留库存预留后为 {guarded} 笔。按 {days} 天假设保质期推演。依赖不代表延误。",
      provSummary: "数据来源",
      provNote: "了解哪些数据来自 SCO，以及 RushProof 如何计算结果。",
      provCoverageTerm: "覆盖与保质期",
      provCoverageDesc: "RushProof 使用 SCO 库存快照，按完整礼篮应用 FEFO。风险库存根据剩余批次估算。",
      provInboundTerm: "在途来货",
      provInboundDesc: "来自 SCO 快照的在途货单与采购订单记录；到货批次保质期为模拟假设，在收货现场核实前未经确认。",
      provSimTerm: "情景与分组模拟",
      provSimDesc: "基于同一快照的条件模型推演；不会移动或重配实体库存，所有订单保持暂扣。",
      provNativeTerm: "本地 SCO 核查",
      provNativeDesc: "供应商准时率指标、库存批次复核与区域天气预警作为独立的本地 SCO 检查运行（无室内实时传感器）。",
    }),
  });

  function currentLocale() {
    const raw = globalThis.HolidayRushLanguage?.getLanguage?.() || page.documentElement?.lang || "en";
    if (Object.prototype.hasOwnProperty.call(LOCAL_COPY, raw)) return raw;
    const base = String(raw).toLowerCase().split(/[-_]/)[0];
    if (base === "pt") return "pt-BR";
    if (base === "es") return "es";
    if (base === "zh") return "zh-Hans";
    return "en";
  }

  function msg(key, values) {
    const dict = LOCAL_COPY[currentLocale()] || LOCAL_COPY.en;
    const template = dict[key] || LOCAL_COPY.en[key] || key;
    return values
      ? String(template).replace(/\{(\w+)\}/g, (token, k) => (k in values ? String(values[k]) : token))
      : template;
  }

  function formatNum(value) {
    return new Intl.NumberFormat(currentLocale()).format(value);
  }

  function formatDay(iso) {
    if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return "";
    return new Intl.DateTimeFormat(currentLocale(), { day: "numeric", month: "short", timeZone: "UTC" })
      .format(new Date(iso.slice(0, 10) + "T00:00:00Z"))
      .replace(/\./g, "");
  }

  function safeRelativeHref(href, fallback) {
    if (typeof href !== "string") return fallback;
    const trimmed = href.trim();
    if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return fallback;
    return trimmed;
  }

  function withReturnHint(href) {
    const safe = safeRelativeHref(href, "/queue.html");
    const [baseAndQuery, hash] = safe.split("#");
    const [pathname, query] = baseAndQuery.split("?");
    const params = new URLSearchParams(query || "");
    if (!params.has("from")) params.set("from", "monday");
    const qs = params.toString();
    return pathname + (qs ? "?" + qs : "") + (hash ? "#" + hash : "");
  }

  function el(tag, className, text) {
    const node = page.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const DRAFT_COPY = Object.freeze({
    en: Object.freeze({
      heading: "Supplier message drafts",
      briefCount: "{count} suppliers ready to review",
      briefEmpty: "No drafts in this snapshot",
      empty: "No supplier drafts are available for this snapshot. Nothing was invented or substituted.",
      supplierLabel: "Supplier",
      textLabel: "Deterministic draft (copy only, nothing is sent)",
      copyBtn: "Copy draft",
      copied: "Draft copied to clipboard.",
      copyFailed: "Could not copy automatically. Select the text above and copy manually.",
      originLine: "Scenario: {scenario} · Source: {source} · Baskets remain on hold until receiving verifies lot and expiry.",
      scenarioDefault: "projection",
      scenarioProjection: "projection",
      scenarioSimulation: "simulation",
      scenarioHeld: "held baskets",
      sourceDefault: "SCO snapshot",
      originAcceptedAnnouncedLines: "accepted announced shipment lines",
      factItem: "{sku}: {qty} units needed by {date} · {baskets} unique held baskets ({orders})",
      altNote: "Internal review only · Alternative supplier option: {alts}. Do not sum or duplicate demand across suppliers.",
      draftGreeting: "Hello {supplier},",
      draftIntro: "Following our {scenario} based on {source} (snapshot {asOf}), baskets remain on hold pending lot and expiry confirmation.",
      draftRequest: "Please confirm availability, lot number, quantity, and expiry date for the items below:",
      draftLine: "- {sku}: {qty} units needed by {date} ({baskets} unique held baskets: {orders})",
      draftClosing: "No dispatch will be released before physical receiving confirms lot and shelf life. Thank you.",
    }),
    "pt-BR": Object.freeze({
      heading: "Rascunhos para fornecedores",
      briefCount: "{count} fornecedores para revisar",
      briefEmpty: "Nenhum rascunho neste snapshot",
      empty: "Não há rascunhos de fornecedores disponíveis neste snapshot. Nenhum dado foi inventado.",
      supplierLabel: "Fornecedor",
      textLabel: "Rascunho determinístico (apenas cópia, nada é enviado)",
      copyBtn: "Copiar rascunho",
      copied: "Rascunho copiado para a área de transferência.",
      copyFailed: "Não foi possível copiar automaticamente. Selecione o texto acima para copiar.",
      originLine: "Cenário: {scenario} · Origem: {source} · As cestas seguem retidas até o recebimento conferir lote e validade.",
      scenarioDefault: "projeção",
      scenarioProjection: "projeção",
      scenarioSimulation: "simulação",
      scenarioHeld: "cestas retidas",
      sourceDefault: "snapshot SCO",
      originAcceptedAnnouncedLines: "linhas aceitas de remessas anunciadas",
      factItem: "{sku}: {qty} unidades necessárias até {date} · {baskets} cestas retidas únicas ({orders})",
      altNote: "Apenas revisão interna · Opção alternativa de fornecedor: {alts}. Não somar nem repetir demanda entre fornecedores.",
      draftGreeting: "Olá, {supplier},",
      draftIntro: "Com base em nossa {scenario} a partir de {source} (base {asOf}), as cestas seguem retidas aguardando confirmação de lote e validade.",
      draftRequest: "Pedimos confirmar disponibilidade, número do lote, quantidade e data de validade para os itens abaixo:",
      draftLine: "- {sku}: {qty} unidades até {date} ({baskets} cestas retidas únicas: {orders})",
      draftClosing: "Nenhuma expedição será liberada antes da conferência física no recebimento. Obrigado.",
    }),
    es: Object.freeze({
      heading: "Borradores para proveedores",
      briefCount: "{count} proveedores para revisar",
      briefEmpty: "Sin borradores en esta instantánea",
      empty: "No hay borradores de proveedores disponibles en esta instantánea. No se inventó ningún dato.",
      supplierLabel: "Proveedor",
      textLabel: "Borrador determinista (solo copia, nada se envía)",
      copyBtn: "Copiar borrador",
      copied: "Borrador copiado al portapapeles.",
      copyFailed: "No se pudo copiar automáticamente. Seleccione el texto de arriba para copiar.",
      originLine: "Escenario: {scenario} · Origen: {source} · Las cestas siguen retenidas hasta verificar lote y caducidad en recepción.",
      scenarioDefault: "proyección",
      scenarioProjection: "proyección",
      scenarioSimulation: "simulación",
      scenarioHeld: "cestas retenidas",
      sourceDefault: "instantánea SCO",
      originAcceptedAnnouncedLines: "líneas aceptadas de envíos anunciados",
      factItem: "{sku}: {qty} unidades necesarias hasta {date} · {baskets} cestas retenidas únicas ({orders})",
      altNote: "Solo revisión interna · Opción alternativa de proveedor: {alts}. No sumar ni repetir la demanda entre proveedores.",
      draftGreeting: "Hola, {supplier},",
      draftIntro: "Según nuestra {scenario} basada en {source} (fecha {asOf}), las cestas siguen retenidas a la espera de confirmar lote y caducidad.",
      draftRequest: "Por favor confirme disponibilidad, número de lote, cantidad y fecha de caducidad para los artículos siguientes:",
      draftLine: "- {sku}: {qty} unidades hasta {date} ({baskets} cestas retenidas únicas: {orders})",
      draftClosing: "No se despachará ningún pedido antes de verificar físicamente el lote y la vida útil en recepción. Gracias.",
    }),
    "zh-Hans": Object.freeze({
      heading: "供应商沟通草稿",
      briefCount: "{count} 家供应商待复核",
      briefEmpty: "此快照暂无草稿",
      empty: "此快照中没有可用的供应商草稿，未编造任何供应商或来货数据。",
      supplierLabel: "供应商",
      textLabel: "确定性草稿（仅复制，不会自动发送）",
      copyBtn: "复制草稿",
      copied: "草稿已复制到剪贴板。",
      copyFailed: "无法自动复制，请手动选择上方文本进行复制。",
      originLine: "场景：{scenario} · 来源：{source} · 在收货核实批次和保质期前，所有礼篮保持暂扣。",
      scenarioDefault: "预测",
      scenarioProjection: "预测",
      scenarioSimulation: "模拟",
      scenarioHeld: "暂扣礼篮",
      sourceDefault: "SCO 快照",
      originAcceptedAnnouncedLines: "已接受的在途来货行",
      factItem: "{sku}：需 {qty} 件，最晚 {date} · {baskets} 个唯一暂扣礼篮（{orders}）",
      altNote: "仅供内部复核 · 可选替代供应商：{alts}。请勿在多家供应商之间重复累加需求。",
      draftGreeting: "{supplier} 您好：",
      draftIntro: "基于 {source}（基准日 {asOf}）的{scenario}，相关礼篮在批次与保质期确认前保持暂扣。",
      draftRequest: "请确认以下物料的可用数量、批次号及到期日：",
      draftLine: "- {sku}：{qty} 件，最晚 {date}（{baskets} 个唯一暂扣礼篮：{orders}）",
      draftClosing: "在收货现场核实批次和保质期之前不会放行发货。谢谢。",
    }),
  });

  function dmsg(key, values) {
    const dict = DRAFT_COPY[currentLocale()] || DRAFT_COPY.en;
    const template = dict[key] || DRAFT_COPY.en[key] || key;
    return values
      ? String(template).replace(/\{(\w+)\}/g, (token, k) => (k in values ? String(values[k]) : token))
      : template;
  }

  const els = {
    skipLink: page.getElementById("monday-skip-link"),
    pageTitle: page.getElementById("monday-page-title"),
    meta: page.getElementById("monday-meta"),
    simPill: page.getElementById("monday-simulation-note"),
    status: page.getElementById("monday-status"),
    statusTitle: page.getElementById("monday-status-title"),
    statusDetail: page.getElementById("monday-status-detail"),
    statusActions: page.getElementById("monday-status-actions"),
    retryBtn: page.getElementById("monday-retry-btn"),
    fallbackQueue: page.getElementById("monday-fallback-queue"),
    content: page.getElementById("monday-content"),
    actionsHeading: page.getElementById("monday-actions-heading"),
    readonlyBadge: page.getElementById("monday-readonly-badge"),
    primaryAction: page.getElementById("monday-primary-action"),
    moreActionsWrap: page.getElementById("monday-more-actions-wrap"),
    moreActionsSummary: page.getElementById("monday-more-actions-summary"),
    secondaryActions: page.getElementById("monday-secondary-actions"),
    provenance: page.getElementById("monday-provenance"),
    provenanceSummary: page.getElementById("monday-provenance-summary"),
    provenanceNote: page.getElementById("monday-provenance-note"),
    provCoverageTerm: page.getElementById("monday-prov-coverage-term"),
    provCoverageDesc: page.getElementById("monday-prov-coverage-desc"),
    provInboundTerm: page.getElementById("monday-prov-inbound-term"),
    provInboundDesc: page.getElementById("monday-prov-inbound-desc"),
    provSimTerm: page.getElementById("monday-prov-sim-term"),
    provSimDesc: page.getElementById("monday-prov-sim-desc"),
    provNativeTerm: page.getElementById("monday-prov-native-term"),
    provNativeDesc: page.getElementById("monday-prov-native-desc"),
    kpis: page.getElementById("monday-kpis"),
    foldWaterfall: page.getElementById("monday-fold-waterfall"),
    waterfallHeading: page.getElementById("monday-waterfall-heading"),
    waterfallBrief: page.getElementById("monday-waterfall-brief"),
    waterfall: page.getElementById("monday-waterfall"),
    inboundCard: page.getElementById("monday-inbound-card"),
    foldInbound: page.getElementById("monday-fold-inbound"),
    inboundHeading: page.getElementById("monday-inbound-heading"),
    inboundBrief: page.getElementById("monday-inbound-brief"),
    inbound: page.getElementById("monday-inbound"),
    partsCard: page.getElementById("monday-parts-card"),
    foldParts: page.getElementById("monday-fold-parts"),
    partsHeading: page.getElementById("monday-parts-heading"),
    partsBrief: page.getElementById("monday-parts-brief"),
    partsTabs: page.getElementById("monday-parts-tabs"),
    curve: page.getElementById("monday-curve"),
    cliffCard: page.getElementById("monday-cliff-card"),
    foldCliff: page.getElementById("monday-fold-cliff"),
    cliffHeading: page.getElementById("monday-cliff-heading"),
    cliffBrief: page.getElementById("monday-cliff-brief"),
    cliff: page.getElementById("monday-cliff"),
    whatifCard: page.getElementById("monday-whatif-card"),
    foldWhatif: page.getElementById("monday-fold-whatif"),
    whatifHeading: page.getElementById("monday-whatif-heading"),
    whatifBrief: page.getElementById("monday-whatif-brief"),
    whatifDisclaimer: page.getElementById("monday-whatif-disclaimer"),
    whatifShelf: page.getElementById("monday-whatif-shelf"),
    whatifDelay: page.getElementById("monday-whatif-delay"),
    draftsCard: page.getElementById("monday-drafts-card"),
    foldDrafts: page.getElementById("monday-fold-drafts"),
    draftsHeading: page.getElementById("monday-drafts-heading"),
    draftsBrief: page.getElementById("monday-drafts-brief"),
    draftsEmpty: page.getElementById("monday-drafts-empty"),
    draftsBody: page.getElementById("monday-drafts-body"),
    draftSupplierLabel: page.getElementById("monday-draft-supplier-label"),
    draftSupplierSelect: page.getElementById("monday-draft-supplier"),
    draftOrigin: page.getElementById("monday-draft-origin"),
    draftFacts: page.getElementById("monday-draft-facts"),
    draftTextLabel: page.getElementById("monday-draft-text-label"),
    draftText: page.getElementById("monday-draft-text"),
    draftCopyBtn: page.getElementById("monday-draft-copy"),
    draftCopyStatus: page.getElementById("monday-draft-copy-status"),
    customersCard: page.getElementById("monday-customers-card"),
    foldCustomers: page.getElementById("monday-fold-customers"),
    customersHeading: page.getElementById("monday-customers-heading"),
    customersBrief: page.getElementById("monday-customers-brief"),
    customersList: page.getElementById("monday-customers-list"),
  };

  let viewState = "loading"; // "loading" | "ready" | "empty" | "error"
  let activePayload = null;
  let selectedPartIndex = 0;
  let selectedDraftSupplierId = "";
  let requestSeq = 0;
  let activeController = null;
  let activeTimer = null;
  const CUSTOMERS_PAGE_SIZE = 12;
  let customersPageIndex = 0;
  let customersKey = null;
  let customersRows = [];
  let customersPager = null;
  let exposureNote = null;

  // Explicit return from a guided case opened from this card (contract rp.monday.risk.v1, sessionStorage only).
  // Leaving: a plain click on a case link records {phase:"out", id, index, snapshot, at}. The shell turns it into
  // phase "back" only when its explicit Monday link is clicked. Here the record is read and erased once, before the
  // fetch, and restored only if every check passes. Anything else falls back to the default view. Nothing is logged.
  const RETURN_KEY = "rp.monday.risk.v1";
  const RETURN_MAX_AGE_MS = 15 * 60 * 1000;
  const RETURN_KEYS = "at,id,index,phase,snapshot";
  const FULL_ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SNAPSHOT_ID = /^[0-9a-f]{64}$/;
  let pendingReturn = null;
  let visibleCaseLinks = new Map();
  const caseLinkInfo = new WeakMap();

  function sessionStore() {
    try {
      return globalThis.sessionStorage || null;
    } catch {
      return null;
    }
  }

  function cameFromCase(id) {
    try {
      const here = globalThis.location;
      const ref = new URL(page.referrer);
      return here?.pathname === "/monday.html" && !here.search && !here.hash &&
        ref.origin === here.origin && ref.pathname === "/" && !ref.username && !ref.password &&
        Array.from(ref.searchParams).length === 2 &&
        ref.searchParams.get("case") === id && ref.searchParams.get("from") === "monday";
    } catch {
      return false;
    }
  }

  function takeReturn() {
    const store = sessionStore();
    if (!store) return null;
    let raw;
    try {
      raw = store.getItem(RETURN_KEY);
      if (raw === null) return null;
      store.removeItem(RETURN_KEY);
    } catch {
      return null;
    }
    let rec;
    try {
      rec = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
    if (Object.keys(rec).sort().join(",") !== RETURN_KEYS) return null;
    const now = Date.now();
    if (rec.phase !== "back" || typeof rec.id !== "string" || !FULL_ORDER_ID.test(rec.id)) return null;
    if (!Number.isSafeInteger(rec.index) || rec.index < 0) return null;
    if (typeof rec.snapshot !== "string" || !SNAPSHOT_ID.test(rec.snapshot)) return null;
    if (!Number.isSafeInteger(rec.at) || rec.at > now || now - rec.at > RETURN_MAX_AGE_MS) return null;
    if (!cameFromCase(rec.id)) return null;
    return rec;
  }

  function rememberCaseOpen(event) {
    if (!event || event.defaultPrevented || (event.button || 0) !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    const link = target && typeof target.closest === "function" ? target.closest("a") : null;
    const info = link ? caseLinkInfo.get(link) : null;
    const snapshot = activePayload?.snapshot_sha256;
    if (!info || !FULL_ORDER_ID.test(info.id) || typeof snapshot !== "string" || !SNAPSHOT_ID.test(snapshot)) return;
    const store = sessionStore();
    if (!store) return;
    try {
      store.setItem(RETURN_KEY, JSON.stringify({ phase: "out", id: info.id, index: info.index, snapshot, at: Date.now() }));
    } catch {
      // Storage denied or full: the link still opens normally, the return simply falls back to the default.
    }
  }

  function restoreReturn(payload) {
    const want = pendingReturn;
    pendingReturn = null;
    if (!want || want.at > Date.now() || Date.now() - want.at > RETURN_MAX_AGE_MS || viewState !== "ready" || !payload || payload.snapshot_sha256 !== want.snapshot) return;
    const rows = Array.isArray(payload.customers_at_risk) ? payload.customers_at_risk : [];
    const row = rows[want.index];
    if (!row || row.order_id !== want.id || row.case_available !== true || rows !== customersRows) return;
    customersPageIndex = Math.floor(want.index / CUSTOMERS_PAGE_SIZE);
    drawCustomersPage();
    const link = visibleCaseLinks.get(want.index);
    if (!link) return;
    if (els.foldCustomers) els.foldCustomers.open = true;
    const settle = () => {
      if (!link.isConnected || els.customersCard.hidden || viewState !== "ready") return;
      link.focus({ preventScroll: true });
      if (typeof link.scrollIntoView !== "function") return;
      try {
        link.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      } catch {
        link.scrollIntoView(false);
      }
    };
    const whenVisible = () => {
      if (page.visibilityState !== "hidden") {
        settle();
        return;
      }
      const onVisible = () => {
        if (page.visibilityState === "hidden") return;
        page.removeEventListener("visibilitychange", onVisible);
        settle();
      };
      page.addEventListener("visibilitychange", onVisible);
    };
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === "function") raf(() => raf(whenVisible));
    else setTimeout(whenVisible, 0);
  }

  function isDesktop() {
    return (globalThis.innerWidth || 1280) >= DESKTOP_BREAKPOINT_PX;
  }

  function applyStaticCopy() {
    page.title = msg("docTitle");
    if (els.skipLink) els.skipLink.textContent = msg("skipLink");
    if (els.pageTitle) els.pageTitle.textContent = msg("pageTitle");
    if (els.retryBtn) els.retryBtn.textContent = msg("retryBtn");
    if (els.fallbackQueue) els.fallbackQueue.textContent = msg("fallbackQueue");
    if (els.actionsHeading) els.actionsHeading.textContent = msg("actionsHeading");
    if (els.readonlyBadge) els.readonlyBadge.textContent = msg("readonlyBadge");
    if (els.provenanceSummary) els.provenanceSummary.textContent = msg("provSummary");
    if (els.provenanceNote) els.provenanceNote.textContent = msg("provNote");
    if (els.provCoverageTerm) els.provCoverageTerm.textContent = msg("provCoverageTerm");
    if (els.provCoverageDesc) els.provCoverageDesc.textContent = msg("provCoverageDesc");
    if (els.provInboundTerm) els.provInboundTerm.textContent = msg("provInboundTerm");
    if (els.provInboundDesc) els.provInboundDesc.textContent = msg("provInboundDesc");
    if (els.provSimTerm) els.provSimTerm.textContent = msg("provSimTerm");
    if (els.provSimDesc) els.provSimDesc.textContent = msg("provSimDesc");
    if (els.provNativeTerm) els.provNativeTerm.textContent = msg("provNativeTerm");
    if (els.provNativeDesc) els.provNativeDesc.textContent = msg("provNativeDesc");
    if (els.waterfallHeading) els.waterfallHeading.textContent = msg("wfHeading");
    if (els.inboundHeading) els.inboundHeading.textContent = msg("inboundHeading");
    if (els.partsHeading) els.partsHeading.textContent = msg("partsHeading");
    if (els.cliffHeading) els.cliffHeading.textContent = msg("cliffHeading");
    if (els.whatifHeading) els.whatifHeading.textContent = msg("whatifHeading");
    if (els.whatifDisclaimer) els.whatifDisclaimer.textContent = msg("whatifDisclaimer");
    if (els.draftsHeading) els.draftsHeading.textContent = dmsg("heading");
    if (els.draftSupplierLabel) els.draftSupplierLabel.textContent = dmsg("supplierLabel");
    if (els.draftTextLabel) els.draftTextLabel.textContent = dmsg("textLabel");
    if (els.draftCopyBtn) els.draftCopyBtn.textContent = dmsg("copyBtn");
    if (els.customersHeading) els.customersHeading.textContent = msg("customersHeading");
  }

  function setStatusView(kind) {
    viewState = kind;
    dropExposureNote();
    applyStaticCopy();
    if (els.content) els.content.hidden = true;
    if (els.simPill) els.simPill.hidden = true;
    if (els.meta) els.meta.textContent = msg("metaNoDate");
    if (!els.status) return;
    els.status.hidden = false;
    els.status.setAttribute("data-state", kind);
    if (kind === "loading") {
      els.statusTitle.textContent = msg("loadingTitle");
      els.statusDetail.textContent = msg("loadingDetail");
      els.statusActions.hidden = true;
    } else if (kind === "empty") {
      els.statusTitle.textContent = msg("emptyTitle");
      els.statusDetail.textContent = msg("emptyDetail");
      els.statusActions.hidden = false;
      if (els.retryBtn) els.retryBtn.hidden = true;
    } else {
      els.statusTitle.textContent = msg("errorTitle");
      els.statusDetail.textContent = msg("errorDetail");
      els.statusActions.hidden = false;
      if (els.retryBtn) els.retryBtn.hidden = false;
    }
  }

  function actionLabelForKind(kind) {
    if (kind === "confirm_lot") return msg("actionKindConfirmLot");
    if (kind === "expedite") return msg("actionKindExpedite");
    if (kind === "notify_customers") return msg("actionKindNotify");
    if (kind === "humidity") return msg("actionKindHumidity");
    return msg("actionKindConfirmLot");
  }

  // Human-readable delivery line: supplier, parts and arrival when the engine sends them; otherwise a short
  // delivery code, never the raw record UUID.
  function deliveryLine(action) {
    const skus = Array.isArray(action?.skus) ? action.skus.filter((sku) => typeof sku === "string") : [];
    if (action?.supplier_name && action?.eta && skus.length) {
      return msg("deliveryFrom", { supplier: action.supplier_name, skus: skus.join(", "), date: formatDay(action.eta) });
    }
    return typeof action?.target === "string" && action.target ? msg("deliveryShort", { id: action.target.slice(0, 8) }) : "";
  }

  function findMatchingInbound(payload, action) {
    if (!action?.target || !Array.isArray(payload?.inbound)) return null;
    return payload.inbound.find((row) => row && row.shipment_id === action.target) || null;
  }

  function primaryShipmentLine(action, inboundMatch) {
    const skus = Array.isArray(action?.skus) ? action.skus.filter((sku) => typeof sku === "string") : [];
    const supplier = action?.supplier_name || inboundMatch?.supplier_name || "";
    const eta = action?.eta || inboundMatch?.eta || "";
    const skuText = skus.length ? skus.join(", ") : (inboundMatch?.sku || "");
    const rawTarget = typeof action?.target === "string" ? action.target.trim() : "";
    if (supplier && eta && skuText) {
      if (rawTarget && rawTarget !== supplier && !rawTarget.includes("·")) {
        return msg("deliveryFromRef", {
          supplier,
          id: rawTarget.slice(0, 8),
          skus: skuText,
          date: formatDay(eta),
        });
      }
      return msg("deliveryFrom", { supplier, skus: skuText, date: formatDay(eta) });
    }
    if (rawTarget && rawTarget.includes("·")) return rawTarget;
    return deliveryLine(action);
  }

  function primaryBasketsLine(primary, rest, sameDelivery) {
    const basket = caseId(primary);
    const basketLabel = basket ? msg("basketLine", { id: basket.slice(0, 8) }) : "";
    const simulated = primary.simulated_baskets_using_shipment;
    if (Number.isInteger(simulated) && simulated > 0) {
      const count = formatNum(simulated);
      return basketLabel
        ? msg("briefBasketsWaiting", { basket: basketLabel, count })
        : msg("briefBasketsWaitingNoId", { count });
    }
    if (Number.isInteger(primary.baskets_saved) && primary.baskets_saved > 0) {
      return basketLabel
        ? msg("briefBasketsSaved", { basket: basketLabel, count: formatNum(primary.baskets_saved) })
        : msg("actionBasketsSaved", { count: formatNum(primary.baskets_saved) });
    }
    if (sameDelivery && rest.length > 0 && basketLabel) {
      return msg("briefBasketsSameDelivery", { basket: basketLabel, extra: formatNum(rest.length) });
    }
    if (basketLabel) {
      return msg("briefBasketSingle", { basket: basketLabel });
    }
    return msg("whatifDisclaimer");
  }

  function primaryExpiryLine(primary) {
    if (primary?.shelf_life_verified === true && typeof primary?.lot_expiry === "string"
        && /^\d{4}-\d{2}-\d{2}$/.test(primary.lot_expiry)) {
      return msg("briefExpiryVerified", { date: formatDay(primary.lot_expiry) });
    }
    if (typeof primary.required_expiry_after === "string"
        && /^\d{4}-\d{2}-\d{2}$/.test(primary.required_expiry_after)
        && Number.isFinite(Date.parse(primary.required_expiry_after))) {
      return msg("briefExpiryRequired", { date: formatDay(primary.required_expiry_after) });
    }
    return msg("briefExpiryCheck");
  }

  function briefRow(labelKey, valueText) {
    const row = el("div", "mp-brief-row");
    row.append(el("dt", "mp-brief-label", msg(labelKey)), el("dd", "mp-brief-value", valueText));
    return row;
  }

  function caseId(action) {
    const href = typeof action?.case === "string" ? action.case : "";
    const match = href.match(/[?&]case=([^&]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  function actionCtaLabel(action) {
    if (action?.kind === "humidity") return msg("openHumidity");
    if (action?.case) return msg("openCase");
    return msg("openQueue");
  }

  function renderActions(payload) {
    const actions = Array.isArray(payload.actions) ? payload.actions : [];
    const primary = actions[0] || null;
    if (!primary) {
      const title = el("p", "mp-primary-title", msg("primaryFallbackTitle"));
      const copy = el("p", "mp-primary-copy", msg("primaryFallbackCopy"));
      const row = el("div", "mp-primary-cta-row");
      const link = el("a", "btn btn-primary", msg("openQueue"));
      link.href = "/queue.html";
      row.append(link);
      els.primaryAction.replaceChildren(title, copy, row);
      els.moreActionsWrap.hidden = true;
      return;
    }

    const rest = actions.slice(1);
    const sameDelivery = Boolean(primary.target && rest.length && rest.every((act) => act.kind === primary.kind && act.target === primary.target));
    const inboundMatch = findMatchingInbound(payload, primary);

    const title = el("p", "mp-primary-title", actionLabelForKind(primary.kind));
    const brief = el("dl", "mp-brief-list");
    brief.setAttribute("aria-label", msg("briefAria"));
    if (primary.kind === "confirm_lot" || primary.kind === "expedite") {
      const shipmentText = primaryShipmentLine(primary, inboundMatch);
      if (shipmentText) brief.append(briefRow("briefLabelShipment", shipmentText));
      brief.append(briefRow("briefLabelBaskets", primaryBasketsLine(primary, rest, sameDelivery)));
      brief.append(briefRow("briefLabelExpiry", primaryExpiryLine(primary)));
    } else {
      brief.append(briefRow("briefLabelBaskets", msg("whatifDisclaimer")));
    }

    const row = el("div", "mp-primary-cta-row");
    const cta = el("a", "btn btn-primary", actionCtaLabel(primary));
    cta.href = withReturnHint(primary.case || "/queue.html");
    row.append(cta);
    els.primaryAction.replaceChildren(title, brief, row);

    if (!rest.length) {
      els.moreActionsWrap.hidden = true;
      els.secondaryActions.replaceChildren();
      return;
    }
    els.moreActionsSummary.textContent = msg(sameDelivery ? "sameDelivery" : "moreActions", { count: formatNum(rest.length) });
    const items = rest.map((act) => {
      const li = el("li", "mp-action-item");
      const textWrap = el("div", "mp-action-item-text");
      const basket = caseId(act);
      const lineTitle = sameDelivery && basket
        ? msg("basketLine", { id: basket.slice(0, 8) })
        : actionLabelForKind(act.kind);
      textWrap.append(el("p", "mp-action-item-title", lineTitle));
      const line = sameDelivery ? "" : deliveryLine(act);
      if (line) textWrap.append(el("p", "mp-action-item-meta", line));
      if (Number.isInteger(act.baskets_saved) && act.baskets_saved > 0) {
        textWrap.append(el("p", "mp-action-item-meta", msg("actionBasketsSaved", { count: formatNum(act.baskets_saved) })));
      }
      const link = el("a", "btn btn-secondary mp-action-link", actionCtaLabel(act));
      link.href = withReturnHint(act.case || "/queue.html");
      li.append(textWrap, link);
      return li;
    });
    els.secondaryActions.replaceChildren(...items);
    els.moreActionsWrap.hidden = false;
  }

  // Critical part tabs follow the WAI-ARIA tabs pattern with automatic activation: one Tab stop (the selected
  // tab), Left and Right cycle, Home and End jump, and every move selects the part and redraws its summary and
  // table. Buttons are reused while the list of parts is the same, so a selection or a language change never
  // tears down the focused button. Focus only moves when the user presses a key on a tab, never on load.
  // Keys with Alt, Ctrl, Meta or Shift are left to the browser and assistive technology.
  const PART_TAB_ID = "monday-part-tab-";
  let partTabs = { key: "", buttons: [] };
  let partsState = { parts: [], curveOpts: null };

  function selectPart(index, moveFocus) {
    const count = partsState.parts.length;
    if (!count) return;
    selectedPartIndex = ((index % count) + count) % count;
    renderCriticalParts(partsState.parts, partsState.curveOpts);
    const btn = partTabs.buttons[selectedPartIndex];
    if (moveFocus && btn && typeof btn.focus === "function") btn.focus();
  }

  function onPartTabKey(event, index) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const last = partsState.parts.length - 1;
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectPart(next, true);
  }

  function partTabButtons(parts) {
    const key = parts.map((part) => String(part.sku)).join("\u0000");
    const reusable = partTabs.key === key && partTabs.buttons.length === parts.length &&
      partTabs.buttons.every((btn) => btn.parentNode === els.partsTabs);
    if (reusable) return partTabs.buttons;
    const buttons = parts.map((part, idx) => {
      const btn = el("button", "mp-part-tab", part.sku);
      btn.type = "button";
      btn.id = PART_TAB_ID + idx;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-controls", els.curve.id);
      btn.addEventListener("click", () => selectPart(idx, false));
      btn.addEventListener("keydown", (event) => onPartTabKey(event, idx));
      return btn;
    });
    els.partsTabs.replaceChildren(...buttons);
    partTabs = { key, buttons };
    return buttons;
  }

  function renderCriticalParts(parts, curveOpts) {
    const charts = globalThis.RushProofMondayCharts;
    if (!Array.isArray(parts) || !parts.length || !charts) {
      els.partsCard.hidden = true;
      return;
    }
    if (selectedPartIndex >= parts.length) selectedPartIndex = 0;
    partsState = { parts, curveOpts };
    const active = parts[selectedPartIndex];
    els.partsCard.hidden = false;
    els.partsBrief.textContent = active.shortage_from
      ? msg("partsBrief", { sku: active.sku, date: formatDay(active.shortage_from) })
      : msg("partsBriefCovered", { sku: active.sku });

    if (parts.length > 1) {
      const buttons = partTabButtons(parts);
      buttons.forEach((btn, idx) => {
        const on = idx === selectedPartIndex;
        btn.setAttribute("aria-selected", on ? "true" : "false");
        btn.setAttribute("tabindex", on ? "0" : "-1");
      });
      els.partsTabs.setAttribute("aria-labelledby", els.partsHeading.id);
      els.partsTabs.hidden = false;
      els.curve.setAttribute("role", "tabpanel");
      els.curve.setAttribute("aria-labelledby", buttons[selectedPartIndex].id);
    } else {
      // A single part is not a choice: no tabs, and no tab or panel attributes pointing at missing tabs.
      els.partsTabs.replaceChildren();
      els.partsTabs.removeAttribute("aria-labelledby");
      els.partsTabs.hidden = true;
      els.curve.removeAttribute("role");
      els.curve.removeAttribute("aria-labelledby");
      partTabs = { key: "", buttons: [] };
    }
    charts.renderCurve(els.curve, active, curveOpts);
  }

  function uniqueOrderIds(item) {
    const raw = Array.isArray(item?.affected_order_ids) ? item.affected_order_ids : [];
    return [...new Set(raw.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim()))];
  }

  function localizedScenario(rawScenario) {
    if (rawScenario === "projection") return dmsg("scenarioProjection");
    if (rawScenario === "simulation") return dmsg("scenarioSimulation");
    if (rawScenario === "held" || rawScenario === "held_baskets") return dmsg("scenarioHeld");
    return typeof rawScenario === "string" && rawScenario.trim() ? rawScenario.trim() : dmsg("scenarioDefault");
  }

  function localizedOrigin(draft) {
    const rawOrigin = draft?.origin ?? draft?.source;
    if (rawOrigin === "accepted_announced_lines") return dmsg("originAcceptedAnnouncedLines");
    return typeof rawOrigin === "string" && rawOrigin.trim() ? rawOrigin.trim() : dmsg("sourceDefault");
  }

  function itemAlternatives(item, drafts) {
    const list = Array.isArray(item?.alternative_supplier_ids)
      ? item.alternative_supplier_ids
      : (Array.isArray(item?.alternative_suppliers)
        ? item.alternative_suppliers
        : (Array.isArray(item?.alternatives) ? item.alternatives : []));
    const byId = new Map();
    for (const d of drafts || []) {
      if (d?.supplier_id && d?.supplier_name) byId.set(String(d.supplier_id), `${d.supplier_name} (${d.supplier_id})`);
    }
    return list
      .map((entry) => {
        if (typeof entry === "string") return byId.get(entry) || entry;
        return entry?.supplier_name || entry?.supplier_id || "";
      })
      .filter((name) => typeof name === "string" && name.trim());
  }

  function buildDeterministicDraftText(draft, payload) {
    const supplier = draft.supplier_name || draft.supplier_id;
    const scenario = localizedScenario(draft.scenario);
    const source = localizedOrigin(draft);
    const asOf = payload?.as_of ? formatDay(payload.as_of) : "";
    const lines = [
      dmsg("draftGreeting", { supplier }),
      "",
      dmsg("draftIntro", { scenario, source, asOf }),
      dmsg("draftRequest"),
    ];
    for (const item of draft.items || []) {
      const orders = uniqueOrderIds(item);
      const shortOrders = orders.slice(0, 6).map((id) => id.slice(0, 8)).join(", ") + (orders.length > 6 ? " ..." : "");
      lines.push(dmsg("draftLine", {
        sku: item.sku,
        qty: formatNum(item.quantity),
        date: formatDay(item.needed_by),
        baskets: formatNum(orders.length),
        orders: shortOrders || "0",
      }));
    }
    lines.push("", dmsg("draftClosing"));
    return lines.join("\n");
  }

  function renderSelectedDraft(draft, payload, drafts) {
    const scenario = localizedScenario(draft.scenario);
    const source = localizedOrigin(draft);
    els.draftOrigin.textContent = dmsg("originLine", { scenario, source });

    const factNodes = (draft.items || []).map((item) => {
      const orders = uniqueOrderIds(item);
      const shortOrders = orders.slice(0, 6).map((id) => id.slice(0, 8)).join(", ") + (orders.length > 6 ? " ..." : "");
      const row = el("div", "mp-draft-fact-row");
      row.append(el("p", "mp-action-item-title", dmsg("factItem", {
        sku: item.sku,
        qty: formatNum(item.quantity),
        date: formatDay(item.needed_by),
        baskets: formatNum(orders.length),
        orders: shortOrders || "0",
      })));
      const alts = itemAlternatives(item, drafts);
      if (alts.length) {
        row.append(el("p", "mp-draft-alt-note", dmsg("altNote", { alts: alts.join(", ") })));
      }
      return row;
    });
    els.draftFacts.replaceChildren(...factNodes);
    els.draftText.value = buildDeterministicDraftText(draft, payload);
    if (els.draftCopyStatus) els.draftCopyStatus.textContent = "";
  }

  function renderSupplierDrafts(payload) {
    if (!els.draftsCard) return;
    const raw = Array.isArray(payload?.supplier_drafts) ? payload.supplier_drafts : [];
    const drafts = raw.filter(
      (d) => d && typeof d === "object" && (d.supplier_id || d.supplier_name) && Array.isArray(d.items) && d.items.length > 0
    );
    els.draftsCard.hidden = false;

    if (!drafts.length) {
      els.draftsBrief.textContent = dmsg("briefEmpty");
      els.draftsEmpty.textContent = dmsg("empty");
      els.draftsEmpty.hidden = false;
      els.draftsBody.hidden = true;
      els.draftFacts.replaceChildren();
      els.draftText.value = "";
      return;
    }

    els.draftsBrief.textContent = dmsg("briefCount", { count: formatNum(drafts.length) });
    els.draftsEmpty.hidden = true;
    els.draftsBody.hidden = false;

    const ids = drafts.map((d) => String(d.supplier_id || d.supplier_name));
    if (!ids.includes(selectedDraftSupplierId)) selectedDraftSupplierId = ids[0];

    const options = drafts.map((d) => {
      const id = String(d.supplier_id || d.supplier_name);
      const opt = el("option", "", d.supplier_name ? `${d.supplier_name} (${d.supplier_id || ""})`.replace(" ()", "") : id);
      opt.value = id;
      return opt;
    });
    els.draftSupplierSelect.replaceChildren(...options);
    els.draftSupplierSelect.value = selectedDraftSupplierId;

    const current = drafts.find((d) => String(d.supplier_id || d.supplier_name) === selectedDraftSupplierId) || drafts[0];
    renderSelectedDraft(current, payload, drafts);
  }

  // Local pages of 12 orders over customers_at_risk only. No extra request. The controls exist once and keep
  // their single click handler. At either end a button is aria-disabled, never disabled, so focus stays put.
  function ensureCustomersPager() {
    if (!customersPager) {
      const box = page.getElementById("monday-customers-pages") || el("div", "mp-customer-pages");
      box.id = "monday-customers-pages";
      box.setAttribute("role", "group");
      const prev = el("button", "btn btn-secondary");
      const status = el("span", "mp-customer-pages-status");
      const next = el("button", "btn btn-secondary");
      prev.type = "button";
      next.type = "button";
      prev.dataset.pageStep = "prev";
      next.dataset.pageStep = "next";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      for (const btn of [prev, next]) {
        btn.setAttribute("aria-controls", "monday-customers-list");
        btn.addEventListener("click", () => stepCustomers(btn.dataset.pageStep === "next" ? 1 : -1));
      }
      box.append(prev, status, next);
      customersPager = { box, prev, status, next };
    }
    const list = els.customersList;
    if (list && list.parentNode && customersPager.box.parentNode !== list.parentNode) {
      list.parentNode.insertBefore(customersPager.box, list);
    }
    return customersPager;
  }

  function dropCustomersPager() {
    if (customersPager && customersPager.box.parentNode) customersPager.box.remove();
  }

  function customersPageCount() {
    return Math.ceil(customersRows.length / CUSTOMERS_PAGE_SIZE);
  }

  function stepCustomers(delta) {
    const target = customersPageIndex + delta;
    if (target < 0 || target >= customersPageCount()) return;
    customersPageIndex = target;
    drawCustomersPage();
  }

  const PROJ_REASONS = new Set(["supply", "protected", "competition"]);

  function validProjectionPart(part) {
    if (!part || typeof part !== "object") return false;
    if (typeof part.sku !== "string" || !part.sku.trim()) return false;
    if (!PROJ_REASONS.has(part.reason)) return false;
    const req = part.required;
    const a = part.eligible;
    const b = part.after_protection;
    const c = part.after_joint;
    if (![req, a, b, c].every((n) => Number.isInteger(n) && n >= 0)) return false;
    if (req <= 0 || c >= req || a < b || b < c) return false;
    if (part.reason === "supply") return a < req;
    if (part.reason === "protected") return a >= req && b < req;
    return b >= req && c < req;
  }

  function indexProjectionReasons(payload) {
    const pr = payload?.projection_reasons;
    if (!pr || typeof pr !== "object") return null;
    if (pr.mode !== "simulation" || pr.release_allowed !== false) return null;
    if (payload.mode !== "simulation" || payload.release_allowed !== false) return null;
    const projection = payload.projection;
    if (!projection || projection.expiry_unconfirmed !== true || projection.shelf_life_verified !== false
        || projection.assumed_life_days !== pr.assumed_life_days || projection.delay_days !== 0
        || projection.basis !== "guarded_atomic_fefo" || projection.expiry_anchor !== "eta_plus_assumed_life"
        || projection.separate_from_stock !== true || !Array.isArray(projection.recovered_order_ids)
        || !Array.isArray(payload.reality?.protected_order_ids)) return null;
    if (pr.expiry_unconfirmed !== true || pr.assumed_life_days !== 60) return null;
    if (payload.assumed_life_days !== pr.assumed_life_days) return null;
    if (typeof pr.snapshot_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(pr.snapshot_sha256) || pr.snapshot_sha256 !== payload?.snapshot_sha256) return null;
    if (typeof pr.as_of !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(pr.as_of) || pr.as_of !== payload?.as_of) return null;
    if (!Array.isArray(pr.rows)) return null;

    const excluded = new Set([...projection.recovered_order_ids, ...payload.reality.protected_order_ids]);
    const deadlines = new Map();
    for (const customer of payload.customers_at_risk) {
      if (!customer || deadlines.has(customer.order_id)) return null;
      deadlines.set(customer.order_id, customer.ship_by);
    }

    const byOrder = new Map();
    const seen = new Set();
    for (const r of pr.rows) {
      if (!r || typeof r !== "object") continue;
      if (typeof r.order_id !== "string" || !r.order_id.trim()) continue;
      if (seen.has(r.order_id)) {
        byOrder.delete(r.order_id);
        continue;
      }
      seen.add(r.order_id);
      if (excluded.has(r.order_id) || deadlines.get(r.order_id) !== r.ship_by) continue;
      if (typeof r.ship_by !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.ship_by)) continue;
      if (!PROJ_REASONS.has(r.stage)) continue;
      if (!Array.isArray(r.parts) || !r.parts.length) continue;
      const seenSkus = new Set();
      let partsOk = true;
      for (const p of r.parts) {
        if (!validProjectionPart(p) || seenSkus.has(p.sku)) {
          partsOk = false;
          break;
        }
        seenSkus.add(p.sku);
      }
      if (!partsOk) continue;
      byOrder.set(r.order_id, r);
    }
    return { days: pr.assumed_life_days, byOrder };
  }

  function buildProjectionDetail(row, projIndex) {
    if (!projIndex || !row || typeof row.order_id !== "string" || !row.order_id) return null;
    const prRow = projIndex.byOrder.get(row.order_id);
    if (!prRow || prRow.ship_by !== row.ship_by) return null;

    const groups = { supply: [], protected: [], competition: [] };
    for (const p of prRow.parts) {
      groups[p.reason].push(p.sku);
    }
    for (const key of Object.keys(groups)) groups[key].sort();

    const details = el("details", "mp-proj-detail");
    const summary = el("summary", "mp-proj-summary", msg("projSummary"));
    const code = row.order_id.slice(0, 8);
    summary.setAttribute("aria-label", `${msg("projSummary")} · ${code}`);
    details.append(summary);

    const body = el("div", "mp-proj-body");
    body.append(el("p", "mp-proj-note", msg("projNote", { days: formatNum(projIndex.days) })));
    const list = el("ul", "mp-proj-list");
    const specs = [
      ["supply", "projGroupSupply"],
      ["protected", "projGroupProtected"],
      ["competition", "projGroupCompetition"],
    ];
    for (const [key, copyKey] of specs) {
      if (!groups[key].length) continue;
      list.append(el("li", "mp-proj-line", msg(copyKey, { skus: groups[key].join(", ") })));
    }
    if (!list.children.length) return null;
    body.append(list);
    details.append(body);
    return details;
  }

  function dropExposureNote() {
    if (exposureNote && exposureNote.parentNode) exposureNote.remove();
    exposureNote = null;
  }

  function validExposure(payload, projIndex) {
    if (!projIndex) return null;
    const pr = payload?.projection_reasons;
    const exp = pr?.exposure;
    if (!exp || typeof exp !== "object") return null;
    if (exp.min_shelf_life_days !== 21) return null;
    if (exp.guarded_dependent !== 0) return null;
    const { original, served, reference_dependent: refDep, guarded_dependent: guardedDep } = exp;
    if (![original, served, refDep, guardedDep].every((n) => Number.isInteger(n) && n >= 0)) return null;
    if (original <= 0 || served < original || refDep <= guardedDep || refDep > original) return null;
    if (Object.keys(exp).length !== 5) return null;
    const { projection: p, reality, waterfall: wf } = payload;
    const stock = reality.protected_order_ids;
    const added = p.recovered_order_ids;
    if (reality.basis !== "atomic_fefo_on_hand" || original !== stock.length
        || original !== reality.served_baskets || original !== reality.protected_baskets
        || original !== p.protected_baskets || original !== wf?.served_today
        || served !== original + added.length || added.length !== p.recovered_baskets
        || added.length !== wf.recoverable_inbound || served !== wf.net_on_time
        || served !== p.guarded_baskets_on_time || served !== p.reference_baskets_on_time
        || served + pr.rows.length !== wf.total || projIndex.byOrder.size !== pr.rows.length) return null;
    // Equal counts can conceal a different set of orders.
    function sameOrders(ids, expected) {
      const unique = new Set(expected);
      return Array.isArray(ids) && ids.length === expected.length && unique.size === expected.length
        && ids.every((id) => typeof id === "string" && id.trim() && unique.delete(id));
    }
    if (!sameOrders(p.reference_order_ids, [...stock, ...added])
        || !sameOrders(p.reference_gained_order_ids, added)
        || !sameOrders(p.reference_lost_order_ids, [])) return null;
    return { original, served, refDep, guardedDep, days: projIndex.days };
  }

  function syncExposureNote(payload, projIndex) {
    const exp = validExposure(payload, projIndex);
    const list = els.customersList;
    const parent = list && list.parentNode;
    if (!exp || !parent) {
      dropExposureNote();
      return;
    }
    if (!exposureNote) {
      exposureNote = el("p", "mp-exposure");
    }
    exposureNote.textContent = msg("projExposure", {
      served: formatNum(exp.served),
      original: formatNum(exp.original),
      ref: formatNum(exp.refDep),
      guarded: formatNum(exp.guardedDep),
      days: formatNum(exp.days),
    });
    const pagerMount = page.getElementById("monday-customers-pages");
    const anchor = pagerMount && pagerMount.parentNode === parent ? pagerMount : list;
    if (exposureNote.parentNode !== parent || exposureNote.nextSibling !== anchor) {
      parent.insertBefore(exposureNote, anchor);
    }
  }

  function drawCustomersPage() {
    const causeLabel = (cause) => {
      if (cause === "expiry") return msg("causeExpiry");
      if (cause === "no_stock") return msg("causeNoStock");
      if (cause === "competition") return msg("causeCompetition");
      return msg("causeLateInbound");
    };
    const projIndex = indexProjectionReasons(activePayload);
    const total = customersRows.length;
    const first = customersPageIndex * CUSTOMERS_PAGE_SIZE;
    const shown = customersRows.slice(first, first + CUSTOMERS_PAGE_SIZE);
    visibleCaseLinks = new Map();
    const rows = shown.map((row, offset) => {
      const li = el("li", "mp-customer-item");
      const text = el("div", "mp-action-item-text");
      const code = String(row.order_id || "").slice(0, 8);
      const title = `${code} · ${causeLabel(row.cause)}`;
      const deadline = msg("customerDue", { date: formatDay(row.ship_by) });
      text.append(
        el("p", "mp-action-item-title", title),
        el("p", "mp-action-item-meta", deadline)
      );
      const projDetail = buildProjectionDetail(row, projIndex);
      if (projDetail) text.append(projDetail);
      li.append(text);
      if (row.case_available !== false) {
        const link = el("a", "btn btn-secondary mp-action-link", msg("openCase"));
        link.href = withReturnHint(`/?case=${encodeURIComponent(row.order_id || "")}#triage-main`);
        // On return, the focused link needs to identify the order even outside the list.
        link.setAttribute("aria-label", `${msg("openCase")} · ${title} · ${deadline}`);
        caseLinkInfo.set(link, { id: String(row.order_id || ""), index: first + offset });
        visibleCaseLinks.set(first + offset, link);
        li.append(link);
      } else if (globalThis.RushProofOrderDelta) {
        const note = globalThis.RushProofOrderDelta.buildNote({
          surface: "monday",
          orderDelta: activePayload?.order_delta,
          snapshotSha: activePayload?.snapshot_sha256,
          asOf: activePayload?.as_of,
          mode: activePayload?.mode,
          releaseAllowed: activePayload?.release_allowed,
          orderId: row.order_id,
          shipBy: row.ship_by,
          caseAvailable: row.case_available,
          cause: row.cause,
        });
        if (note) text.append(note);
      }
      return li;
    });
    els.customersList.replaceChildren(...rows);
    if (total <= CUSTOMERS_PAGE_SIZE) {
      dropCustomersPager();
      return;
    }
    const pager = ensureCustomersPager();
    const last = customersPageCount() - 1;
    // Do not make operators page through every stock hold to find a projected exception.
    const firstPending = projIndex ? customersRows.findIndex(row => projIndex.byOrder.has(row.order_id)) : -1;
    if (firstPending >= CUSTOMERS_PAGE_SIZE) {
      if (!pager.jump) {
        const jump = el("button", "btn btn-secondary mp-proj-jump");
        jump.type = "button";
        jump.setAttribute("aria-controls", "monday-customers-list");
        jump.addEventListener("click", () => {
          customersPageIndex = Math.floor(pager.pendingIndex / CUSTOMERS_PAGE_SIZE);
          drawCustomersPage();
          const summary = els.customersList.querySelector(".mp-proj-summary");
          summary?.focus({ preventScroll: true });
          summary?.scrollIntoView({ block: "center" });
        });
        pager.box.append(jump);
        pager.jump = jump;
      }
      pager.pendingIndex = firstPending;
      pager.jump.textContent = msg("projJump");
    } else if (pager.jump) {
      pager.jump.remove();
      pager.jump = null;
    }
    pager.box.setAttribute("aria-label", msg("customersPagesLabel"));
    pager.prev.textContent = msg("customersPrev");
    pager.next.textContent = msg("customersNext");
    pager.prev.setAttribute("aria-disabled", String(customersPageIndex === 0));
    pager.next.setAttribute("aria-disabled", String(customersPageIndex === last));
    pager.status.textContent = msg("customersRange", {
      from: formatNum(first + 1),
      to: formatNum(first + shown.length),
      total: formatNum(total),
    });
  }

  function renderCustomers(customers, payload) {
    if (!Array.isArray(customers) || !customers.length) {
      customersRows = [];
      customersPageIndex = 0;
      customersKey = null;
      dropExposureNote();
      dropCustomersPager();
      els.customersCard.hidden = true;
      return;
    }
    // A new base restarts at the first page. A language change re-renders the same base and keeps the page.
    const key = JSON.stringify([payload?.snapshot_sha256 || "", payload?.as_of || "", customers.length]);
    if (key !== customersKey) {
      customersKey = key;
      customersPageIndex = 0;
    }
    customersRows = customers;
    customersPageIndex = Math.min(customersPageIndex, customersPageCount() - 1);
    els.customersCard.hidden = false;
    // Offer the delay comparison only when the impact view is really on this page.
    const comparable = Boolean(globalThis.RushProofImpact && page.getElementById("monday-impact"));
    els.customersBrief.textContent = msg(comparable ? "customersBriefCompare" : "customersBrief", {
      count: formatNum(customers.length),
    });
    drawCustomersPage();
    syncExposureNote(payload, indexProjectionReasons(payload));
  }

  function syncDefaultFoldOpen(preserveUserState) {
    if (preserveUserState) return;
    const desktop = isDesktop();
    if (els.foldWaterfall) els.foldWaterfall.open = desktop;
    if (els.foldInbound) els.foldInbound.open = desktop;
    if (els.foldParts) els.foldParts.open = desktop;
    if (els.foldCliff) els.foldCliff.open = desktop;
    if (els.foldWhatif) els.foldWhatif.open = desktop;
    if (els.foldDrafts) els.foldDrafts.open = false;
    if (els.foldCustomers) els.foldCustomers.open = false;
  }

  function renderPayload(payload, preserveFoldState) {
    const charts = globalThis.RushProofMondayCharts;
    applyStaticCopy();
    const counts = charts?.waterfallCounts?.(payload?.waterfall);
    // Accepted shipment lines decide whether any incoming projection may be shown. Incoherent lines are refused.
    const scope = counts ? charts?.shipmentScope?.(payload) : null;
    if (!counts || !scope) {
      setStatusView("error");
      return;
    }
    const wf = payload.waterfall;
    if (counts.total === 0) {
      setStatusView("empty");
      return;
    }

    viewState = "ready";
    if (els.status) els.status.hidden = true;
    if (els.content) els.content.hidden = false;

    els.meta.textContent = payload.as_of
      ? msg("metaTemplate", { date: formatDay(payload.as_of) })
      : msg("metaNoDate");

    const assumedLife = Number.isInteger(payload.assumed_life_days) ? payload.assumed_life_days : 60;
    if (!scope.noLines && Number.isInteger(wf.recoverable_inbound) && wf.recoverable_inbound > 0) {
      els.simPill.textContent = msg("simPill", {
        recoverable: formatNum(wf.recoverable_inbound),
        days: formatNum(assumedLife),
      });
      els.simPill.hidden = false;
    } else {
      els.simPill.hidden = true;
    }

    syncDefaultFoldOpen(preserveFoldState);

    renderActions(payload);
    charts.renderKpis(els.kpis, wf, payload.snapshot_sha256);

    const briefKey = counts.served === 1
      ? (counts.held === 1 ? "wfOneEach" : "wfOneComplete")
      : (counts.held === 1 ? "wfOneHeld" : "wfBrief");
    els.waterfallBrief.textContent = msg(LOCAL_COPY[currentLocale()]?.[briefKey] ? briefKey : "wfBrief", {
      served: formatNum(counts.served),
      blocked: formatNum(counts.held),
    });
    charts.renderWaterfall(els.waterfall, wf, assumedLife, payload.snapshot_sha256, scope);

    if (Array.isArray(payload.inbound) && payload.inbound.length) {
      els.inboundCard.hidden = false;
      els.inboundBrief.textContent = msg("inboundBrief", { count: formatNum(payload.inbound.length) });
      charts.renderInbound(els.inbound, payload.inbound);
    } else {
      els.inboundCard.hidden = true;
    }

    renderCriticalParts(payload.critical_parts, {
      asOf: payload.as_of,
      riskThrough: payload.risk_through,
      assumedLifeDays: assumedLife,
      noLines: scope.noLines,
    });

    if (Array.isArray(payload.expiry_cliff) && payload.expiry_cliff.length) {
      const already = Number.isInteger(payload.already_ineligible) ? payload.already_ineligible : 0;
      els.cliffCard.hidden = false;
      els.cliffBrief.textContent = msg("cliffBrief", { units: formatNum(already) });
      charts.renderCliff(els.cliff, payload.expiry_cliff, already);
    } else {
      els.cliffCard.hidden = true;
    }

    const shelfSeries = Array.isArray(payload.shelf_life_sensitivity) ? payload.shelf_life_sensitivity : [];
    const delaySeries = Array.isArray(payload.sensitivity) ? payload.sensitivity : [];
    // Both what-if series vary incoming shipments (shelf life, delay): nothing to vary without accepted lines.
    if (!scope.noLines && (shelfSeries.length || delaySeries.length)) {
      els.whatifCard.hidden = false;
      els.whatifBrief.textContent = msg("whatifBrief");
      if (shelfSeries.length) {
        const startIdx = Math.max(0, shelfSeries.findIndex((p) => p.days === assumedLife));
        charts.renderWhatIf(els.whatifShelf, shelfSeries, {
          key: "days",
          unit: msg("unitDays"),
          label: msg("whatifShelfLabel"),
          caption: msg("whatifShelfCaption"),
          startIndex: startIdx >= 0 ? startIdx : 0,
        });
        els.whatifShelf.hidden = false;
      } else {
        els.whatifShelf.hidden = true;
      }
      if (delaySeries.length) {
        charts.renderWhatIf(els.whatifDelay, delaySeries, {
          key: "delay_days",
          unit: msg("unitDays"),
          label: msg("whatifDelayLabel"),
          caption: msg("whatifDelayCaption"),
          startIndex: 0,
        });
        els.whatifDelay.hidden = false;
      } else {
        els.whatifDelay.hidden = true;
      }
    } else {
      els.whatifCard.hidden = true;
    }

    renderSupplierDrafts(payload);
    renderCustomers(payload.customers_at_risk, payload);
    const impact = page.getElementById("monday-impact");
    if (impact && globalThis.RushProofImpact) {
      globalThis.RushProofImpact.render(impact, currentLocale(), payload.snapshot_sha256);
      impact.hidden = false;
    }
  }

  function cancelPending() {
    if (activeTimer !== null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  function loadMonday() {
    cancelPending();
    const seq = ++requestSeq;
    let settled = false;
    setStatusView("loading");

    const controller = typeof AbortController === "function" ? new AbortController() : null;
    activeController = controller;

    function finish(data, isError) {
      if (settled || seq !== requestSeq) return;
      settled = true;
      if (activeTimer !== null) {
        clearTimeout(activeTimer);
        activeTimer = null;
      }
      activeController = null;
      if (isError) {
        activePayload = null;
        pendingReturn = null;
        setStatusView("error");
      } else {
        activePayload = data;
        renderPayload(data, false);
        restoreReturn(data);
      }
    }

    activeTimer = setTimeout(() => {
      if (settled || seq !== requestSeq) return;
      controller?.abort();
      finish(null, true);
    }, REQUEST_TIMEOUT_MS);

    const fetchOpts = controller
      ? { method: "GET", cache: "no-store", signal: controller.signal }
      : { method: "GET", cache: "no-store" };

    Promise.resolve()
      .then(() => fetch("/api/monday", fetchOpts))
      .then((res) => {
        if (settled || seq !== requestSeq) return undefined;
        if (!res || !res.ok) throw new Error("Monday API unavailable");
        return res.json();
      })
      .then((data) => {
        if (settled || seq !== requestSeq) return;
        finish(data, false);
      })
      .catch(() => {
        if (settled || seq !== requestSeq) return;
        finish(null, true);
      });
  }

  if (els.retryBtn) {
    els.retryBtn.addEventListener("click", () => loadMonday());
  }

  if (els.draftSupplierSelect) {
    els.draftSupplierSelect.addEventListener("change", () => {
      selectedDraftSupplierId = els.draftSupplierSelect.value;
      if (activePayload) renderSupplierDrafts(activePayload);
    });
  }

  if (els.draftCopyBtn) {
    els.draftCopyBtn.addEventListener("click", async () => {
      const text = els.draftText ? els.draftText.value : "";
      if (!text) return;
      try {
        if (globalThis.navigator?.clipboard?.writeText) {
          await globalThis.navigator.clipboard.writeText(text);
        } else if (els.draftText && typeof page.execCommand === "function") {
          els.draftText.select();
          page.execCommand("copy");
        } else {
          throw new Error("Clipboard unavailable");
        }
        if (els.draftCopyStatus) els.draftCopyStatus.textContent = dmsg("copied");
      } catch {
        if (els.draftCopyStatus) els.draftCopyStatus.textContent = dmsg("copyFailed");
      }
    });
  }

  page.addEventListener("holidayrush:languagechange", () => {
    if (viewState === "ready" && activePayload) {
      renderPayload(activePayload, true);
    } else {
      setStatusView(viewState);
    }
  });

  if (els.customersList) {
    els.customersList.addEventListener("click", rememberCaseOpen);
  }

  pendingReturn = takeReturn();
  loadMonday();
})();
