// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

export interface Api {
  dbPing: () => Promise<{ ok: boolean; message: string; offline?: boolean }>
  hostinger: {
    status: () => Promise<{ configured: boolean; hint: string; updated_at: string | null; updated_by: string | null }>
    plans: (refresh?: boolean) => Promise<Row>
    alert: () => Promise<Row | null>
    setToken: (token: string | null) => Promise<{ configured: boolean }>
  }
  revision: () => Promise<number>
  db: {
    snapshot: () => Promise<{
      at: string
      tables: number
      rows: number
      bytes: number
      gz: string
      gzBytes: number
      fileName: string
    }>
  }
  config: {
    get: () => Promise<{ url: string }>
    save: (url: string, token: string) => Promise<{ ok: boolean; message: string }>
  }
  suppliers: {
    tdsRecalc: (supplierId: number, companyId: number) => Promise<{ findings: Row[]; changed: number }>
    tdsRecalcFix: (supplierId: number, companyId: number, ids: number[]) => Promise<{ findings: Row[]; changed: number }>
    purchaseCounts: () => Promise<Record<string, number>>
  }
  bankLedgers: {
    names: () => Promise<Record<string, string>>
  }
  data: {
    list: (table: string) => Promise<Row[]>
    get: (table: string, id: number) => Promise<Row | null>
    create: (table: string, values: Row) => Promise<{ id?: number; pending?: boolean }>
    update: (table: string, id: number, values: Row) => Promise<{ id: number }>
    remove: (table: string, id: number) => Promise<{ id: number }>
  }
  approvals: {
    list: () => Promise<Row[]>
    mine: () => Promise<Row[]>
    pendingCount: () => Promise<number>
    approve: (id: number) => Promise<{ id: number; createdId: number }>
    reject: (id: number, reason: string) => Promise<{ id: number }>
  }
  push: {
    key: () => Promise<{ key: string }>
    status: () => Promise<Row>
    subscribe: (subscription: Row, userId: number, ua?: string) => Promise<{ ok: true }>
    unsubscribe: (endpoint: string) => Promise<{ ok: true }>
    test: (userId: number) => Promise<{ sent: number; gone: number; failed: number; devices: number }>
    broadcast: (
      title: string,
      body: string,
      userId: number
    ) => Promise<{ sent: number; gone: number; failed: number; devices: number }>
  }
  settings: {
    get: (key: string) => Promise<string | null>
    set: (key: string, value: string) => Promise<void>
    all: () => Promise<Record<string, string>>
  }
  notify: {
    rules: () => Promise<Row[]>
    saveRule: (v: Row) => Promise<{ key: string }>
    resetRule: (key: string) => Promise<{ key: string }>
    preview: (key: string) => Promise<Row[]>
    people: () => Promise<Row[]>
    mutes: (userId: number) => Promise<string[]>
    mute: (userId: number, key: string, muted: boolean) => Promise<{ key: string }>
    run: () => Promise<{ raised: number; resolved: number; held: number; failed: string[] }>
    list: (userId: number, isAdmin: boolean, limit?: number) => Promise<Row[]>
    markRead: (userId: number, ids: number[]) => Promise<{ read: number }>
    markUnread: (userId: number, id: number) => Promise<{ id: number }>
    clear: (userId: number, isAdmin: boolean) => Promise<{ read: number }>
  }
  history: {
    list: (entity: string, id: number) => Promise<Row[]>
  }
  bargains: {
    list: (from?: string, to?: string, companyIds?: number[], forModule?: string) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number; bargain_no: string }>
    update: (
      id: number,
      values: Row
    ) => Promise<{ id: number; bargain_no: string; rate_changed_from: number | null; rate: number }>
    linkedInvoices: (id: number) => Promise<Row[]>
    linkedVouchers: (id: number) => Promise<Row[]>
    voucherChoices: (id: number, vchType?: string) => Promise<Row>
    linkVoucher: (id: number, entryId: number, note?: string) => Promise<{ id: number }>
    unlinkVoucher: (id: number, linkId: number) => Promise<{ id: number }>
    adjustments: (id: number) => Promise<Row[]>
    rerateInvoices: (
      bargainId: number,
      rate: number,
      orderIds: number[]
    ) => Promise<{ updated: Row[]; failed: Row[] }>
    setInvoiceRate: (
      orderId: number,
      bargainId: number,
      rate: number
    ) => Promise<{ order_id: number; bargain_id: number; rate: number }>
    remove: (id: number) => Promise<{ id: number }>
    adjust: (id: number, delta: number, note?: string, date?: string) => Promise<{ id: number; qty: number }>
    moveBalance: (id: number, values: Row) => Promise<{ id: number; bargain_no: string; moved: number }>
  }
  orders: {
    dnNotes: (id: number) => Promise<Row>
    dnNotesSet: (id: number, links: { entry_id: number; kind: string }[]) => Promise<{ linked: number }>
    dnNoteMap: () => Promise<Row[]>
    bargainNotes: (id: number) => Promise<Row[]>
    list: (forModule?: string, companyId?: number, companyIds?: number[]) => Promise<Row[]>
    intercompanySource: (id: number) => Promise<Row | null>
    create: (values: Row) => Promise<{ id: number }>
    randomInvoiceNo: (companyId?: number) => Promise<string>
    createInvoice: (values: Row) => Promise<{ group: string; ids: number[] }>
    updateInvoice: (group: string, values: Row) => Promise<{ group: string; ids: number[] }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    advance: (id: number, toStatus: string, data: Row) => Promise<{ id: number }>
    fyTaxable: (supplierId: number, date: string, excludeId: number) => Promise<number>
    unmapped: () => Promise<Row[]>
    bargainLines: (id: number) => Promise<Row[]>
    bargainInterest: (id: number) => Promise<Row[]>
    consignmentDraws: (companyIds?: number[]) => Promise<Row[]>
    unmappedCount: () => Promise<number>
    map: (id: number, lines: Row[], force?: boolean) => Promise<{ id: number; bargain_id: number; valueDiff: number; toppedUp: { bargain_no: string; qty: number }[] }>
  }
  company: {
    list: () => Promise<Row[]>
    setActive: (id: number) => Promise<{ id: number }>
    getActive: () => Promise<{ id: number }>
  }
  factory: {
    list: () => Promise<Row[]>
    save: (v: Row) => Promise<{ id: number }>
    active: () => Promise<Row | null>
    companies: (factoryId?: number) => Promise<number[]>
  }
  consignment: {
    list: (forModule?: string) => Promise<Row[]>
    summary: (range?: { from?: string; to?: string }) => Promise<Row[]>
    invoices: (range?: { from?: string; to?: string }) => Promise<Row[]>
    outs: (range?: { from?: string; to?: string }) => Promise<Row[]>
    outCreate: (values: Row) => Promise<{ id: number }>
    outDelete: (id: number) => Promise<{ id: number }>
    outGateChoices: () => Promise<Row[]>
    outLink: (id: number, gateId: number | null) => Promise<{ id: number }>
    pending: () => Promise<Row[]>
    lots: (supplierId?: number, productId?: number) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    saveOpening: (values: Row) => Promise<{ id: number }>
    openingLog: (supplierId: number, productId: number) => Promise<Row[]>
    openingLots: (supplierId: number, productId: number) => Promise<Row[]>
    assignGroup: (
      ids: number[],
      v: { lot_no?: string; terminal_no?: string }
    ) => Promise<{ updated: number; lot_no: string | null; terminal_no: string | null }>
    unlinkDraw: (orderId: number) => Promise<{ id: number; freed: number }>
    unlinkDrawsFor: (
      supplierId: number,
      productId: number
    ) => Promise<{ invoices: number; freed: number }>
    renameLot: (values: {
      supplier_id: number
      product_id: number
      from_lot?: string | null
      from_terminal?: string | null
      to_lot?: string | null
      to_terminal?: string | null
    }) => Promise<{ updated: number; lot_no: string | null; terminal_no: string | null }>
    kin: (id: number) => Promise<Row>
  }
  orderQuality: {
    list: (id: number) => Promise<Row[]>
    save: (id: number, rows: Row[]) => Promise<{ id: number }>
    waive: (id: number, waived: boolean, note?: string) => Promise<{ id: number; waived: boolean }>
  }
  tankers: {
    list: (all?: boolean, forModule?: string) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    advance: (id: number, toStatus: string, data: Row) => Promise<{ id: number }>
    revert: (id: number) => Promise<{ id: number; status: string }>
    replace: (id: number, values: Row) => Promise<{ id: number }>
    quality: (id: number) => Promise<Row[]>
    qualityMany: (ids: number[]) => Promise<Row[]>
    ffaHistory: (productId?: number, limit?: number) => Promise<Row[]>
    saveQuality: (id: number, rows: Row[]) => Promise<{ id: number }>
  }
  dashboard: {
    stats: (all?: boolean) => Promise<Row>
    production: (a: { all?: boolean; from: string; to: string }) => Promise<Row[]>
    position: (all?: boolean) => Promise<Row>
    layout: () => Promise<Row>
    saveLayout: (hidden: string[]) => Promise<Row>
  }
  productMerge: {
    preview: (fromId: number, toId: number) => Promise<Row>
    apply: (fromId: number, toId: number) => Promise<Row>
    list: () => Promise<Row[]>
  }
  productionPlan: {
    get: (date: string, to?: string) => Promise<Row>
    save: (date: string, rows: Row[]) => Promise<{ count: number }>
  }
  vouchers: {
    list: (args?: { from?: string; to?: string; vchType?: string | string[]; companyId?: number }) => Promise<Row[]>
    cashflow: (args?: { from?: string; to?: string; companyId?: number; onlySplits?: boolean; vchType?: string }) => Promise<Row>
    summary: (args?: { from?: string; to?: string; companyId?: number }) => Promise<Row>
    get: (id: number) => Promise<Row | null>
    subtypes: () => Promise<Row[]>
    typeCounts: (a: { companyId: number; from?: string; to?: string }) => Promise<Row[]>
    setValueDate: (id: number, valueDate: string | null) => Promise<{ id: number; value_date: string | null }>
    setLineAllocs: (lineId: number, allocs: Row[]) => Promise<{ id: number; allocs: number }>
    setLineSplits: (lineId: number, splits: { name: string; amount: number; note?: string | null; branch?: string | null; color?: string | null; remark?: string | null }[]) => Promise<{ id: number; parts: number }>
    subtypeCreate: (values: { base_type: string; name: string }) => Promise<{ id: number }>
    subtypeRename: (values: { id: number; name: string }) => Promise<{ id: number }>
    subtypeDelete: (id: number) => Promise<{ id: number }>
    subtypeSet: (values: { entry_id: number; subtype: string | null }) => Promise<{ id: number; subtype: string | null }>
    setDnKind: (id: number, kind: string) => Promise<{ id: number; kind: string | null }>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    alterInfo: (id: number) => Promise<Row>
    alterOwned: (id: number, values: Row) => Promise<{ id: number }>
    nextCode: (vchType: string, companyId?: number) => Promise<string>
    forDocument: (entity: 'order' | 'sale' | 'lc' | 'bd' | 'trading', id: number) => Promise<Row>
  }
  tags: {
    list: (companyId?: number) => Promise<Row[]>
    create: (name: string, colour?: string, companyId?: number) => Promise<Row>
    rename: (id: number, name: string, colour?: string) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number; removed: number }>
    forRefs: (entity: string, refs: unknown[], companyId?: number) => Promise<Record<string, Row[]>>
    set: (entity: string, ref: unknown, tagIds: number[]) => Promise<{ tags: number }>
    contents: (id: number) => Promise<Row[]>
  }
  journal: {
    trialBalance: (args?: { from?: string; to?: string; companyId?: number }) => Promise<Row>
    groups: (companyId?: number) => Promise<Row[]>
    groupNames: () => Promise<Row[]>
    groupTree: (companyId?: number) => Promise<Row[]>
    ledgerMap: (companyId?: number) => Promise<Row[]>
    renameLedger: (id: number, name: string, companyId?: number) => Promise<{ id: number; from: string; to: string }>
    mergePreview: (fromId: number, intoId: number, companyId?: number) => Promise<Row>
    mergeLedgers: (fromId: number, intoId: number, keepName?: string, keep?: number[], companyId?: number, crossSideOk?: boolean) => Promise<{ id: number; name: string; lines: number; removed: boolean }>
    mapLedger: (postsAs: string, useName: string, note?: string) => Promise<{ id: number }>
    unmapLedger: (id: number) => Promise<{ id: number }>
    releasePreview: (id: number) => Promise<Row>
    releaseOldName: (id: number, companyIds: number[]) => Promise<{ id: number; name: string; moved: number[] }>
    createGroup: (a: { name: string; under?: string | number | null; nature?: string }) => Promise<{ id: number }>
    renameGroup: (id: number, name: string) => Promise<{ id: number }>
    moveGroup: (id: number, parentId: number | null, nature?: string) => Promise<{ id: number }>
    deleteGroup: (id: number) => Promise<{ id: number }>
    deleteLedger: (id: number) => Promise<{ id: number; name: string }>
    setAccountGroup: (id: number, group: string) => Promise<{ id: number }>
    setAccountsGroup: (ids: number[], group: string) => Promise<{ moved: number; group: string }>
    setAccountsHidden: (ids: number[], hidden: boolean, companyId?: number) => Promise<{ changed: number; hidden: boolean }>
    billsOutstanding: (
      account: string,
      companyId?: number,
      opts?: { asOf?: string; side?: 'customer' | 'supplier'; settled?: boolean; provisional?: boolean; fifo?: boolean }
    ) => Promise<Row>
    pendingRefs: (account: string, companyId?: number, side?: 'customer' | 'supplier', all?: boolean) => Promise<Row[]>
    tradingAccount: (from?: string, to?: string, companyId?: number) => Promise<Row[]>
    booksFrom: (companyId?: number) => Promise<string | null>
    setBooksFrom: (date: string | null, companyId?: number) => Promise<{ ok: true }>
    openings: (companyId?: number) => Promise<Row>
    moveOpenings: (accountIds: number[], fromCompanyId: number, toCompanyId: number) => Promise<{ moved: number; rows: Row[] }>
    saveOpenings: (rows: Row[], companyId?: number) => Promise<{ saved: number }>
    opening: (accountId: number, companyId?: number) => Promise<Row>
    accounts: (companyId?: number) => Promise<Row[]>
    accountNames: () => Promise<Row[]>
    createAccount: (name: string, group?: string, companyId?: number) => Promise<{ id: number }>
    splitNames: () => Promise<string[]>
    partyGsts: (accountId: number) => Promise<{ gstin: string; state: string; party: string }[]>
    statement: (accountId: number, companyId?: number) => Promise<Row[]>
    provisional: (accountId: number, companyId?: number) => Promise<Row[]>
    addEntry: (data: Row) => Promise<{ id: number }>
    deleteEntry: (id: number) => Promise<{ id: number }>
  }
  ledger: {
    suppliers: () => Promise<Row[]>
    transporters: () => Promise<Row[]>
    customers: () => Promise<Row[]>
    addEntry: (data: Row) => Promise<{ id: number }>
    deleteEntry: (partyType: string, id: number) => Promise<{ id: number }>
  }
  auth: {
    login: (username: string, password: string) => Promise<Row>
  }
  access: {
    entityHistory: (
      entity: string | string[],
      selector: { id?: number | null; key?: string | null; detail?: string | null; limit?: number }
    ) => Promise<Row[]>
    heartbeat: (
      userId: number,
      username: string
    ) => Promise<{ blocked: boolean; revoked?: boolean; role?: string; full_name?: string; permissions?: unknown }>
    entryWindows: () => Promise<Record<string, string>>
    liveUsers: () => Promise<Row[]>
    ips: () => Promise<Row[]>
    setIp: (id: number, active: boolean) => Promise<{ id: number }>
    logs: (filter?: Row) => Promise<{ rows: Row[]; users: string[]; entities: string[] }>
  }
  session: {
    setUser: (id: number | null, username: string) => Promise<{ ok: true }>
  }
  users: {
    list: () => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
  }
  formulations: {
    list: (opts?: { includeHidden?: boolean }) => Promise<Row[]>
    items: (id: number) => Promise<Row[]>
    versions: (id: number) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
  }
  stock: {
    list: (range?: { from?: string; to?: string }, companyIds?: number[]) => Promise<Row[]>
    needs: () => Promise<Row[]>
    fifoMap: (args: { productId: number; companyIds?: number[]; asOf?: string; qty: number; all?: boolean }) => Promise<Row>
    breakdown: (companyIds?: number[], range?: { from?: string; to?: string }) => Promise<Record<number, { receipt: Row[]; dispatch: Row[]; packed: Row[]; produced: Row[]; consumed: Row[]; recirculated: Row[] }>>
    registers: (companyIds?: number[], range?: { from?: string; to?: string }) => Promise<{ receipts: Row[]; dispatches: Row[] }>
    daybook: (from: string, to: string) => Promise<{ vouchers: Row[]; material: Row[] }>
    transfers: () => Promise<Row[]>
    adjustments: (productId: number, companyIds?: number[]) => Promise<Row[]>
    adjust: (values: { product_id: number; qty: number; date?: string; note: string; company_id?: number }) => Promise<{ id: number }>
    deleteAdjustment: (id: number) => Promise<{ id: number }>
    transfer: (values: Row) => Promise<{ id: number }>
    deleteTransfer: (id: number) => Promise<{ id: number }>
  }
  stockCount: {
    previous: (date: string) => Promise<{ source_date: string | null; items: Row[] }>
    sheet: (date: string) => Promise<Row[]>
    list: (date: string) => Promise<Row[]>
    save: (date: string, items: Row[]) => Promise<{ count: number }>
    history: (from: string, to: string) => Promise<Row[]>
  }
  formulationSubcategory: {
    list: () => Promise<Row[]>
    save: (values: Row) => Promise<{ id: number }>
    delete: (id: number) => Promise<{ id: number }>
  }
  outsideTanker: {
    list: (date?: string) => Promise<Row[]>
    save: (v: Row) => Promise<{ id: number }>
    nil: (date: string, slot: string) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ ok: true }>
  }
  work: {
    board: (date?: string, userId?: number) => Promise<Row>
    cutoff: () => Promise<string>
    requestDay: (date: string, userId: number, reason?: string) => Promise<{ id: number; work_date: string; state: string }>
    decideDay: (id: number, approve: boolean, userId: number, note?: string) => Promise<{ id: number; state: string }>
    setDayOpen: (
      userIds: number[],
      date: string,
      open: boolean,
      userId: number,
      note?: string
    ) => Promise<{ opened: number; closed: number; work_date: string }>
    setCutoff: (cutoff: string, userId?: number, day?: string) => Promise<{ cutoff: string; cutoff_day: string }>
    setUserCutoff: (
      targetId: number,
      cutoff: string,
      day?: string,
      userId?: number
    ) => Promise<{ id: number; cutoff: string; cutoff_day: string; own: boolean }>
    processes: () => Promise<Row[]>
    activity: (args?: { from?: string; to?: string; userId?: number }) => Promise<Row[]>
    activityOk: (ids: number[], ok: boolean) => Promise<{ count: number }>
    saveProcess: (values: Row, userId?: number) => Promise<{ id: number }>
    removeProcess: (id: number, userId?: number) => Promise<{ id: number; retired: boolean }>
    reorderProcesses: (ids: number[], userId?: number) => Promise<{ ok: true }>
    tick: (taskId: number, userId: number) => Promise<{ id: number; state: string }>
    untick: (taskId: number, userId: number) => Promise<{ id: number; state: string }>
    redo: (taskId: number, userId: number) => Promise<{ id: number; state: string }>
    approve: (taskId: number, userId: number, note?: string) => Promise<{ id: number; state: string }>
    sendBack: (taskId: number, userId: number, note: string) => Promise<{ id: number; state: string }>
    note: (taskId: number, userId: number, text: string) => Promise<{ id: number }>
    assign: (values: Row, userId: number) => Promise<{ id: number; ids: number[] }>
    removeTask: (taskId: number, userId: number) => Promise<{ id: number }>
  }
  stockOpening: {
    list: (companyId?: number) => Promise<Row>
    save: (
      rows: Row[],
      asOf: string,
      companyId?: number,
      version?: string
    ) => Promise<{ saved: number; cleared: number }>
    handOverPp: (date: string, companyId?: number) => Promise<{ from: string; moved: number; rows: Row[] }>
    putBackPp: (rows: Row[], companyId?: number) => Promise<{ restored: number }>
    date: (companyId?: number) => Promise<string>
    sets: (companyId?: number) => Promise<Row[]>
    setLines: (setId: number) => Promise<Row[]>
    ppStages: (companyId?: number) => Promise<Row[]>
    addPpStage: (name: string, companyId?: number) => Promise<Row>
    removePpStage: (
      stageId: number,
      companyId?: number
    ) => Promise<{ removed: number; kept: number; retired: boolean; name: string }>
    savePp: (
      productId: number,
      lines: Row[],
      companyId?: number,
      version?: string
    ) => Promise<{ total: number; lines: number; saved_lines?: Row[] }>
    ppVessels: (productId: number, companyId?: number) => Promise<Row[]>
    ppWriteoffs: (productId: number, companyId?: number) => Promise<Row[]>
    writeOffPp: (
      productId: number,
      stageId: number,
      qty: number,
      note: string,
      companyId?: number
    ) => Promise<{ product_id: number; stage_id: number; qty: number }>
    ppReceivers: (productId: number, companyId?: number) => Promise<Row[]>
    movePp: (
      productId: number,
      stageId: number,
      qty: number,
      toProductId: number,
      toStageId: number,
      note: string,
      companyId?: number
    ) => Promise<{ product_id: number; to_product_id: number; qty: number }>
    ppFreeTotals: (productIds: number[], companyId?: number, asOf?: string) => Promise<Record<number, { without: number; with: number }>>
  }
  skuOpening: {
    list: (asOf?: string) => Promise<Row>
    date: () => Promise<string>
    save: (rows: Row[], asOf: string) => Promise<{ saved: number; cleared: number }>
  }
  skuStock: {
    breakdown: (date?: string | { from?: string; to?: string }) => Promise<Row[]>
    list: (date?: string | { from?: string; to?: string }) => Promise<Row[]>
    adjustments: (id: number) => Promise<Row[]>
    deleteAdjustment: (id: number) => Promise<{ id: number; packaging_id: number }>
    adjust: (
      id: number,
      delta: number,
      note?: string,
      date?: string,
      kind?: string
    ) => Promise<{ id: number; on_hand: number }>
  }
  bankVerify: {
    list: (opts?: { companyId?: number; from?: string; to?: string; state?: 'pending' | 'done' | 'all' }) => Promise<Row[]>
    set: (id: number, done: boolean, note?: string) => Promise<{ id: number; done: boolean }>
  }
  transporterFreight: {
    list: (
      side: 'purchase' | 'sales',
      opts?: { companyId?: number; from?: string; to?: string; transporterId?: number; state?: 'all' | 'unbilled' | 'billed' }
    ) => Promise<Row[]>
    kpis: (side: 'purchase' | 'sales', opts?: { companyId?: number; from?: string; to?: string }) => Promise<Row>
    bills: (companyId?: number) => Promise<Row[]>
    billsOf: (kind: 'order' | 'sale', ids: number[]) => Promise<Row[]>
    createBill: (values: Row) => Promise<{ id: number }>
    updateBill: (id: number, values: Row) => Promise<{ id: number }>
    deleteBill: (id: number, companyId?: number) => Promise<{ id: number }>
    orphanBills: (companyId?: number) => Promise<Row[]>
    rcmRegister: (opts?: { companyId?: number; from?: string; to?: string }) => Promise<Row[]>
    postRcm: (id: number, pct?: number, companyId?: number) => Promise<{ id: number }>
    raiseShortageNote: (lineId: number, date?: string, companyId?: number) => Promise<{ note_id: number; note_no: string }>
    unraiseShortageNote: (lineId: number, companyId?: number) => Promise<{ id: number }>
    waiveShortage: (lineId: number, reason: string, companyId?: number, insurance?: boolean) => Promise<{ id: number; entry_id: number | null }>
    recoveries: (lineId: number, companyId?: number) => Promise<Row[]>
    recoveryCandidates: (lineId: number, q: string, companyId?: number) => Promise<Row[]>
    linkRecovery: (lineId: number, entryId: number, companyId?: number) => Promise<{ id: number }>
    unlinkRecovery: (id: number, companyId?: number) => Promise<{ id: number }>
    unwaiveShortage: (lineId: number, companyId?: number) => Promise<{ id: number }>
    reject: (lineId: number, reason: string, companyId?: number) => Promise<{ id: number }>
    unreject: (lineId: number, companyId?: number) => Promise<{ id: number }>
  }
  notes: {
    list: (companyId?: number) => Promise<Row[]>
    items: (id: number) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number; note_no: string }>
    update: (id: number, values: Row) => Promise<{ id: number; note_no: string }>
    remove: (id: number, companyId?: number) => Promise<{ id: number }>
    relinkCandidates: (id: number) => Promise<Row[]>
    relink: (id: number, entryId: number) => Promise<{ id: number; entry_id: number }>
  }
  production: {
    list: (forModule?: string) => Promise<Row[]>
    items: (id: number) => Promise<Row[]>
    mix: (id: number) => Promise<Row>
    // The Complete Production Report in one call: the product columns with
    // their opening/receiving, and every batch of the period with its
    // consumption lines and its recipe ratio.
    report: (
      range?: { from?: string; to?: string },
      companyIds?: number[]
    ) => Promise<{ from: string; to: string; products: Row[]; batches: Row[] }>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    ppDraws: (productionId: number) => Promise<{ product_id: number; ffa: string; qty: number }[]>
  }
  sales: {
    list: (companyIds?: number[], forModule?: string, desk?: string) => Promise<Row[]>
    randomInvoiceNo: (companyId?: number) => Promise<string>
    invoiceGaps: (companyId?: number, from?: string, to?: string) => Promise<Row>
    cancelInvoiceNo: (values: Row) => Promise<{ prefix: string; number: number }>
    uncancelInvoiceNo: (values: Row) => Promise<{ prefix: string; number: number }>
    series: (companyId?: number) => Promise<Row>
    fyTaxable: (customerId: number, date: string, excludeId: number) => Promise<number>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    setStatus: (id: number, status: string) => Promise<{ id: number }>
    setStage: (id: number, stage: string, force?: boolean, date?: string) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    createInvoice: (values: Row) => Promise<{ group: string; ids: number[] }>
    updateInvoice: (group: string, values: Row) => Promise<{ group: string; ids: number[] }>
    fixDate: (id: number, date: string) => Promise<{ id: number; from: string; to: string }>
    cancelledNos: (companyId?: number) => Promise<Row[]>
    shortageNotes: (id: number) => Promise<Row>
    shortageCnInfo: (id: number) => Promise<Row | null>
    shortageNotesSet: (id: number, entryIds: number[]) => Promise<{ linked: number }>
    shortageNoteMap: () => Promise<Row[]>
    tdsPreview: (id: number) => Promise<Row>
    tdsPost: (values: { sale_id: number; amount: number; ledger: string; date?: string }) => Promise<{ entry_id: number }>
    tdsRemove: (id: number) => Promise<{ ok: true }>
    tdsNone: (id: number, on: boolean) => Promise<{ ok: true }>
    supplyInfo: (id: number) => Promise<Row>
    supplyLinks: () => Promise<Row[]>
    supplyRaise: (values: { sale_id: number; from_company_id: number; invoice_no: string; date?: string; lines: { id: number; qty: number; rate: number }[]; tags: string[] }) => Promise<{ group: string }>
    supplyRemove: (id: number) => Promise<{ ok: true }>
    tdsMap: (companyIds?: number[]) => Promise<Row[]>
    setInvoiceStage: (group: string, stage: string, force?: boolean, date?: string, received?: Record<string, number | null>) => Promise<{ group: string }>
    removeInvoice: (group: string) => Promise<{ group: string }>
    removeInvoiceOfSale: (saleId: number) => Promise<{ group: string }>
    rejectInvoice: (group: string, reason: string) => Promise<{ group: string }>
    comments: () => Promise<Record<string, unknown>[]>
    commentAdd: (group: string, body: string) => Promise<{ id: number }>
    commentDelete: (id: number) => Promise<{ id: number }>
    rejectReasons: () => Promise<string[]>
    rejectReasonFav: (reason: string, on: boolean) => Promise<string[]>
    cancelDelivery: (
      group: string,
      reason: string,
      freightQty?: Record<string, number | null>
    ) => Promise<{ group: string; lines: number }>
    unrejectInvoice: (group: string) => Promise<{ group: string }>
  }
  skuRates: {
    partyCounts: () => Promise<Row[]>
    parties: (packagingId: number) => Promise<number[]>
    setParties: (packagingId: number, customerIds: number[]) => Promise<{ count: number }>
    list: (id: number) => Promise<Row[]>
    save: (id: number, rows: Row[]) => Promise<{ saved: number; cleared: number }>
  }
  salesBargains: {
    list: (from?: string, to?: string, companyIds?: number[], forModule?: string) => Promise<Row[]>
    returns: (companyIds?: number[]) => Promise<Row[]>
    unattributedReturns: (companyIds?: number[]) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number; bargain_no: string }>
    update: (
      id: number,
      values: Row
    ) => Promise<{ id: number; bargain_no: string; rate_changed_from: number | null; rate: number }>
    remove: (id: number) => Promise<{ id: number }>
    linkedInvoices: (id: number) => Promise<Row[]>
    linkedVouchers: (id: number) => Promise<Row[]>
    voucherChoices: (id: number, vchType?: string) => Promise<Row>
    linkVoucher: (id: number, entryId: number, note?: string) => Promise<{ id: number }>
    unlinkVoucher: (id: number, linkId: number) => Promise<{ id: number }>
    rerateInvoices: (id: number, rate: number, saleIds: number[]) => Promise<{ updated: Row[]; failed: Row[] }>
    adjust: (id: number, delta: number, note?: string, date?: string) => Promise<{ id: number; qty: number }>
    moveBalance: (id: number, values: Row) => Promise<{ id: number; bargain_no: string; moved: number }>
  }
  gate: {
    list: () => Promise<Row[]>
    nextNo: (direction?: 'in' | 'out') => Promise<string>
    dispatchableSales: () => Promise<Row[]>
    waivedOuts: () => Promise<Row[]>
    waiveOut: (group: string, reason: string) => Promise<{ group: string }>
    unwaiveOut: (group: string) => Promise<{ group: string }>
    waiveOuts: (groups: string[], reason: string) => Promise<{ done: string[]; failed: { group: string; error: string }[] }>
    partyCategories: () => Promise<Row[]>
    mncHoldings: () => Promise<Row[]>
    mncOut: (id: number, gross: number, supplierId: number, productId: number, outDate?: string | null, mncReason?: string) => Promise<Row>
    forRecord: (q: { orderId?: number; saleIds?: number[]; invoiceGroup?: string }) => Promise<{ rows: Row[]; hidden: number; window_from: string }>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    complete: (id: number, gross: number, tare: number) => Promise<{ id: number }>
    weights: (
      id: number,
      gross: number | null,
      tare: number | null,
      awaitingGrossOut?: boolean | null,
      dispatchQty?: number | string | null,
      invoiceGroup?: string | string[] | null,
      outDate?: string | null,
      outTime?: string | null,
      mncReason?: string
    ) => Promise<{ id: number; status: string; net: number | null; missing: string | null }>
    skipWeighment: (id: number) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    reject: (id: number, reason: string) => Promise<{ id: number }>
    unreject: (id: number, mncReason?: string) => Promise<{ id: number }>
  }
  treasury: {
    alerts: (all?: boolean) => Promise<Row>
    paymentTracker: (companyIds?: number[]) => Promise<Row[]>
    trackerReject: (key: string, reason?: string | null) => Promise<{ key: string }>
    trackerRestore: (key: string) => Promise<{ key: string }>
    settleLcBill: (id: number, date?: string) => Promise<{ id: number }>
    reopenLcBill: (id: number) => Promise<{ id: number }>
  }
  lc: {
    refundDues: () => Promise<Record<string, number>>
    refundTotals: () => Promise<Record<string, { booked: number; refunded: number; due: number }>>
    refundInfo: (id: number) => Promise<Row>
    refundLink: (id: number, entryId: number) => Promise<{ id: number }>
    refundRecord: (id: number, values: { date: string; amount: number; bank: string }) => Promise<{ id: number }>
    refundUndo: (refundId: number) => Promise<{ id: number }>
    list: (companyId?: number, companyIds?: number[]) => Promise<Row[]>
    issuances: (lcId: number) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number; warning?: string }>
    update: (id: number, values: Row) => Promise<{ id: number; warning?: string }>
    remove: (id: number) => Promise<{ id: number }>
    reject: (id: number, values: Row) => Promise<{ id: number }>
    reinstate: (id: number) => Promise<{ id: number }>
    parts: (id: number) => Promise<Row[]>
    repayParts: (id: number, values: Row) => Promise<{ repayment_id: number; closed: boolean; rebate: number }>
    undoPartRepayment: (id: number) => Promise<{ parts: number[] }>
    issue: (values: Row) => Promise<{ id: number }>
    removeIssuance: (id: number) => Promise<{ id: number }>
    editPreclosure: (id: number, values: Row) => Promise<{ id: number }>
    payParty: (id: number, values: Row) => Promise<{ id: number; installment_no: number }>
    removeInstallment: (id: number) => Promise<{ installment_no: number }>
    editPart: (id: number, partNo: number, values: Row) => Promise<{ installment_no: number }>
    allRepayments: () => Promise<Row[]>
    repayments: (lcId: number) => Promise<Row[]>
    saveRepayment: (values: Row) => Promise<{ id: number }>
    removeRepayment: (id: number) => Promise<{ id: number }>
    paymentIn: (id: number, amount: number, date?: string, selectedKeys?: string[]) => Promise<{ id: number; date: string }>
    paymentIns: (lcId: number) => Promise<Row[]>
    removePaymentIn: (id: number) => Promise<{ id: number }>
    openTradingInvoices: (lcId: number) => Promise<Row[]>
    preclose: (
      id: number,
      values: {
        preclose_date: string
        amount: number
        comm_charges?: number
        bank_charges?: number
        charges?: { account?: string; amount?: number | string }[]
        premature_interest?: number
        premature_interest_direction?: 'credit_to_us' | 'pay_to_party'
        release_margin?: boolean
      }
    ) => Promise<{ id: number }>
    unpreclose: (id: number) => Promise<{ id: number; removed: string[] }>
    changeParty: (id: number, partyId: number) => Promise<{ id: number; moved: number }>
    partyPreview: (id: number, partyId: number) => Promise<Record<string, unknown>>
    getLimit: (bankId?: number, from?: string, to?: string, companyIds?: number[]) => Promise<Row>
    bankLimits: () => Promise<Row[]>
    commission: (id: number) => Promise<Row>
    upfrontInterest: (id: number) => Promise<Row>
    upfrontChoices: (id: number, from?: string, to?: string) => Promise<Row[]>
    saveUpfrontInterest: (id: number, values: Row) => Promise<{ id: number }>
    commissionCandidates: (id: number, q?: string, ledgerId?: number, dateFrom?: string, dateTo?: string) => Promise<Row[]>
    setCommissionPct: (id: number, pct: number | null) => Promise<{ id: number }>
    linkCommission: (id: number, entryId: number | null) => Promise<{ id: number }>
    refund: (id: number) => Promise<Row>
    refundCandidates: (id: number, q?: string, ledgerId?: number, dateFrom?: string, dateTo?: string) => Promise<Row[]>
    linkRefund: (id: number, entryId: number | null) => Promise<{ id: number }>
    saveLimit: (values: Row) => Promise<{ id: number }>
  }
  files: {
    pickDocument: () => Promise<{ path: string | null }>
    openDocument: (path: string) => Promise<{ ok: boolean }>
  }
  bankRecon: {
    import: (values: Row) => Promise<{ id: number; count: number }>
    imports: () => Promise<Row[]>
    deleteImport: (id: number) => Promise<{ id: number }>
    list: (filter: Row) => Promise<Row[]>
    suggest: (lineId: number) => Promise<Row | null>
    reconcile: (lineId: number, values: Row) => Promise<{ id: number }>
    markMisc: (lineId: number) => Promise<{ id: number }>
    unreconcile: (lineId: number) => Promise<{ id: number }>
    setSubEntry: (lineId: number, values: Row) => Promise<{ id: number }>
  }
  cashRegister: {
    list(args: { companyId?: number; from?: string; to?: string }): Promise<{ opening: number; rows: Row[] }>
    create(values: Row): Promise<{ id: number }>
    update(id: number, values: Row): Promise<{ id: number }>
    remove(id: number): Promise<{ id: number }>
    link(id: number, entryIds: number[]): Promise<{ linked: number }>
    unlink(id: number, entryId: number): Promise<{ id: number }>
    voucherChoices(args: { companyId?: number; from?: string; to?: string; q?: string }): Promise<Row[]>
    parties(args: { companyId?: number }): Promise<string[]>
    parts(args: { companyId?: number; exceptId?: number }): Promise<Row[]>
  }
  fd: {
    list: () => Promise<Row[]>
    lcLiens: (lcId: number) => Promise<Row[]>
    lcNeed: (lcId: number) => Promise<{ margin: number; margin_pct: number; held: number; left: number }>
    save: (values: Row) => Promise<{ id: number }>
    close: (id: number, values: Row) => Promise<{ id: number }>
    reopen: (id: number) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    addLien: (values: { fd_id: number; lc_id: number; amount: number; date?: string; note?: string }) => Promise<{ id: number }>
    move: (values: { id: number; company_id: number; pin: string }) => Promise<{ id: number; company_id: number }>
    setPin: (values: { pin: string; old_pin?: string }) => Promise<{ set: true }>
    tdsPct: () => Promise<{ pct: number }>
    setTdsPct: (pct: number) => Promise<{ pct: number }>
    pinStatus: () => Promise<{ set: boolean }>
    releaseLien: (id: number, date?: string) => Promise<{ id: number }>
    deleteLien: (id: number) => Promise<{ id: number }>
    release: (values: Row) => Promise<{ id: number; closed: boolean }>
    renew: (values: Row) => Promise<{ id: number }>
    undo: (id: number) => Promise<{ id: number }>
    linkEntries: (values: { movement_id: number; entry_ids: number[] }) => Promise<{ id: number }>
    voucherChoices: (values: { fd_id: number; date?: string; movement_id?: number }) => Promise<Row[]>
    trimLien: (id: number) => Promise<{ id: number; amount: number }>
  }
  billDiscounting: {
    refundDues: () => Promise<Record<string, number>>
    refundTotals: () => Promise<Record<string, { booked: number; refunded: number; due: number }>>
    refundInfo: (id: number) => Promise<Row>
    refundLink: (id: number, entryId: number) => Promise<{ id: number }>
    refundRecord: (id: number, values: { date: string; amount: number; bank: string }) => Promise<{ id: number }>
    refundUndo: (refundId: number) => Promise<{ id: number }>
    list: (filter?: Row) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    adminUpdate: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    repay: (
      id: number,
      values: {
        repay_date?: string
        settle_via?: 'bank' | 'party'
        ref?: string | null
        release_margin?: boolean
        amount?: number | string | null
        // What the bank took on top of the principal, in the same debit.
        comm_charges?: number | string | null
        bank_charges?: number | string | null
        // Interest paid in the same debit — gross.
        interest?: number | string | null
        penalty?: number | string | null
        penalty_pct?: number | string | null
        penalty_days?: number | string | null
        charges?: { account: string; amount: number }[]
        note?: string | null
        party_id?: number | null
        // The bank the money left from; the bill's own bank when left out.
        bank_account?: string | null
        // Other bills this same bank debit also settled.
        also?: { bd_id?: number | string; amount?: number | string }[]
        // TDS held on the interest and the ledger it goes to.
        tds_ledger?: string | null
        tds_amount?: number | string | null
      }
    ) => Promise<{ id: number; amount: number; outstanding: number; closed: boolean; rep_id?: number }>
    repayments: (id: number) => Promise<Row[]>
    interestSchedule: (id: number) => Promise<Row[]>
    excessInterest: (id: number) => Promise<Row[]>
    repayInterestPreview: (id: number) => Promise<Row>
    repayInterestApply: (id: number, alloc: { bd_id: number; gross: number }[]) => Promise<{ moved: number }>
    adjustExcessInterest: (id: number) => Promise<{ adjusted: number; gross: number }>
    removeInterestAdjustment: (id: number) => Promise<void>
    interestWindow: (id: number, toDate?: string) => Promise<Row>
    payInterestUpto: (
      id: number,
      v: { to_date: string; note?: string | null; post?: boolean; bank_account?: string | null }
    ) => Promise<{ id: number; gross: number; tds: number; net: number; days: number; posted: boolean }>
    interestPayments: (id: number) => Promise<Row[]>
    cumulativeInterest: (values: { nbfc_id: number; from_date?: string; to_date: string; till_month_end?: boolean }) => Promise<Row[]>
    periodInterestSummary: (values: { nbfc_id: number; from_date: string; to_date: string; till_month_end?: boolean }) => Promise<Row>
    cumulativePayments: (nbfcId?: number | null) => Promise<Row[]>
    convertInterestPayments: (entryIds: number[], viaNbfc: boolean) => Promise<{ converted: number; skipped: number; failed: string[] }>
    editCumulativePayment: (values: { entry_id: number; paid_date?: string; bank_account?: string | null; tds_ledger?: string | null; note?: string | null; amounts?: Record<string, number | string>; via_nbfc?: boolean }) => Promise<{ entry_id: number; gross: number; tds: number; net: number }>
    refunds: () => Promise<Row[]>
    refundCandidates: (values: { q?: string; since?: string; from?: string; to?: string; expected?: number; ledgerId?: number }) => Promise<Row[]>
    linkRefund: (values: { journal_entry_id: number; parts: { bd_id: number; amount: number }[]; close_ids?: number[]; note?: string; income_ledger?: string | null }) => Promise<{ entry_id: number; bills: number; amount: number; journal?: { journal_id: number | null; adopted: boolean } }>
    unlinkRefund: (entryId: number) => Promise<{ entry_id: number; dropped: number }>
    bookRefundIncome: (receiptId: number, ledger?: string) => Promise<{ journal_id: number | null; adopted: boolean; amount: number }>
    closeRefunds: (values: { bd_ids: number[]; note?: string }) => Promise<{ closed: number }>
    reopenRefund: (bdId: number) => Promise<{ bd_id: number }>
    createRefundReceipt: (values: { date: string; bank: string; income_ledger: string; note?: string; parts: { bd_id: number; amount: number }[]; close_ids?: number[] }) => Promise<{ entry_id: number; journal_id: number; bills: number; amount: number }>
    payCumulativeInterest: (values: { nbfc_id: number; from_date?: string; to_date: string; paid_date?: string; bank_account?: string | null; bd_ids: number[]; amounts?: Record<string, number | string>; tds_ledger?: string | null; note?: string | null; via_nbfc?: boolean; till_month_end?: boolean }) => Promise<{ entry_id: number; bills: number; gross: number; tds: number; net: number }>
    payInterest: (
      id: number,
      values: {
        to_date: string
        paid_date?: string
        amount?: number | string | null
        note?: string | null
        post?: boolean
        bank_account?: string | null
      }
    ) => Promise<{ id: number; gross: number; net: number; posted: boolean }>
    deleteInterest: (id: number) => Promise<{ id: number }>
    postInterest: (id: number) => Promise<{ id: number; journal_entry_id: number }>
    allRepayments: () => Promise<Row[]>
    linkedOrders: (id: number) => Promise<Row[]>
    salesInvoices: (id: number) => Promise<Row[]>
    parties: (id: number) => Promise<Row[]>
    allParties: () => Promise<Row[]>
    openTradingInvoices: (id: number) => Promise<Row[]>
    paymentIns: (id: number) => Promise<Row[]>
    paymentIn: (
      id: number,
      amount: number,
      date?: string,
      keys?: string[],
      method?: string,
      account?: string,
      ref?: string
    ) => Promise<{ id: number; date: string }>
    deletePaymentIn: (id: number) => Promise<{ id: number }>
    deleteRepayment: (id: number) => Promise<{ id: number; bd_id: number }>
    editRepayment: (id: number, values: Row) => Promise<{ id: number; bd_id: number; entry_id: number }>
    markReceived: (id: number, date?: string, route?: string, account?: string | null, firstPart?: number | null, firstReceipt?: number | null, legs?: Row[] | null, note?: string | null) => Promise<{ id: number; date: string }>
    receiptParts: (id: number) => Promise<Row[]>
    receivePart: (id: number, values: Row) => Promise<{ id: number; part_no: number; ref: string; interest: number }>
    removeReceiptPart: (id: number) => Promise<{ part_no: number; ref: string }>
    partyPayments: (id: number) => Promise<Row[]>
    payParty: (id: number, values: Row) => Promise<{ id: number; part_no: number }>
    removePartyPayment: (id: number) => Promise<{ part_no: number }>
    unmarkReceived: (id: number) => Promise<{ id: number }>
    splits: (id: number) => Promise<Row[]>
    splitSave: (values: Row) => Promise<{ id: number }>
    splitDelete: (id: number) => Promise<{ id: number }>
    reopen: (id: number) => Promise<{ id: number }>
    upfrontInterest: (id: number, date?: string, account?: string) => Promise<{ id: number } | null>
    reverseUpfrontInterest: (id: number) => Promise<{ id: number }>
    setVoucherBank: (id: number, entryId: number, account: string) => Promise<{ id: number; account: string }>
    setRoute: (id: number, route: string, account?: string, shares?: Row[]) => Promise<{ id: number; route: string }>
    kpis: () => Promise<Row>
    chargeTypes: () => Promise<{ label: string; ledger: string; preset: boolean }[]>
    addChargeType: (label: string) => Promise<{ label: string; ledger: string; preset: boolean }>
    limits: () => Promise<Row>
    setCombinedLimit: (value: number | string | null) => Promise<{ value: number | null }>
    limitReductions: (nbfcId?: number) => Promise<Row[]>
    addLimitReduction: (values: Row) => Promise<{ id: number; sanctioned: number; limit_now: number }>
    deleteLimitReduction: (id: number) => Promise<{ id: number }>

  }
  repairs: {
    duplicateSales: (companyId?: number) => Promise<Row>
    checks: (companyId?: number) => Promise<Row>
    genericBank: () => Promise<Row[]>
    moveGenericBank: (companyId: number, account: string) => Promise<{ lines: number; vouchers: number; account: string }>
    removeDuplicateSales: (entryIds: number[], companyId?: number) => Promise<{ removed: number; revenue: number }>
    saleTds: (companyId?: number) => Promise<Row>
    clearSaleTds: (keys: string[], companyId?: number) => Promise<{ invoices: number; vouchers: number; tds: number }>
    lcCharges: () => Promise<Row>
    outwardFreight: () => Promise<Row>
    fixOutwardFreight: (ids: number[]) => Promise<{ fixed: number; freight: number }>
    loadedFreight: () => Promise<Row>
    fixLoadedFreight: (ids: number[]) => Promise<{ fixed: number; cut: number }>
    nettedFreight: () => Promise<Row>
    fixNettedFreight: (ids: number[]) => Promise<{ fixed: number }>
    orphanShortageNotes: () => Promise<Row>
    fixOrphanShortageNotes: (ids: number[]) => Promise<{ fixed: number }>
    saleShortageLost: () => Promise<Row>
    fixSaleShortageLost: (ids: number[]) => Promise<{ fixed: number }>
    shortageReprice: () => Promise<Row>
    fixShortageReprice: (ids: number[]) => Promise<{ fixed: number }>
    bdThrough: () => Promise<Row>
    fixBdThrough: (ids: number[]) => Promise<{ fixed: number; journals: number }>
    bdSplit: () => Promise<Row>
    fixBdSplit: (ids: number[]) => Promise<{ fixed: number }>
    excessInt: () => Promise<Row>
    fixExcessInt: (ids: number[]) => Promise<{ fixed: number }>
    wrongCompany: () => Promise<Row>
    splitTanker: () => Promise<Row>
    paisa: () => Promise<Row>
    fixPaisa: (ids: number[]) => Promise<Row>
    fixSplitTanker: (ids: number[]) => Promise<Row>
    staleTds: () => Promise<Row>
    branchFold: (companyId?: number) => Promise<Row[]>
    foldBranches: (keys: string[], companyId?: number) => Promise<{ folded: string[]; skipped: { branch: string; reason: string }[] }>
    purchaseInterest: () => Promise<Row>
    bdInterestJournals: () => Promise<Row>
    bdInterestUndo: () => Promise<Row>
    undoBdInterest: (ids: number[]) => Promise<{ changed: number; failed: { id: number; error: string }[] }>
    fixBdInterestJournals: (ids: number[], tdsLedger: string, tdsPct: number) => Promise<{ changed: number; failed: { id: number; error: string }[] }>
    fixPurchaseInterest: (ids: number[]) => Promise<{ changed: number }>
    paymentIns: () => Promise<Row>
    lcLedgers: () => Promise<Row>
    saveLcLedgers: (values: Row) => Promise<Row>
    fixLcLedgers: (ids: number[]) => Promise<{ moved: number; vouchers: number }>
    fixPaymentIns: (keys: string[]) => Promise<{ removed: number }>
    parkingCopies: () => Promise<Row>
    fixParkingCopies: (keys: string[]) => Promise<{ removed: number; chains: number }>
    fixStaleTds: (ids: number[]) => Promise<Row>
    moveWrongCompany: (ids: number[]) => Promise<{ moved: number; codes: string[] }>
    sharedLedgers: () => Promise<Row>
    fixSharedLedgers: (keys: string[]) => Promise<{ fixed: number; lines: number; ledgers: string[] }>
    partyClashes: (name: string, side: 'customer' | 'supplier') => Promise<Row[]>
    shadowedRedirects: () => Promise<Row>
    fixShadowedRedirects: (moves: { line_id: number; to_id: number }[]) => Promise<{ moved: number; amount: number; redirects: number }>
    legacySplit: () => Promise<Row>
    fixLegacySplit: () => Promise<{ moved: number; redirects: number }>
    fixLcCharges: (ids: number[]) => Promise<{ fixed: number; charges: number }>
  }
  trading: {
    list: (forModule?: string, companyIds?: number[]) => Promise<Row[]>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    payments: (companyIds?: number[]) => Promise<Row[]>
    chains: () => Promise<Row[]>
    chainLinkable: (values: Row) => Promise<Row[]>
    chainCreate: (values: Row) => Promise<{ id: number }>
    chainDelete: (id: number) => Promise<{ id: number }>
  }
  tallyNotes: {
    preview: (values: Row) => Promise<Row>
    saveMap: (values: Row) => Promise<{ key: string }>
    createLedger: (values: Row) => Promise<{ id: number; name: string }>
    post: (values: Row) => Promise<{ created: { vch_no: string; id: number }[]; skipped: { vch_no: string; reason: string }[] }>
    salesCheck: (values: Row) => Promise<Row>
    salesPreview: (values: Row) => Promise<Row>
    postSales: (values: Row) => Promise<{ created: { vch_no: string; id: number }[]; skipped: { vch_no: string; reason: string }[] }>
    registerCheck: (values: Row) => Promise<Row>
    registerPreview: (values: Row) => Promise<Row>
    postRegister: (values: Row) => Promise<{ created: { vch_no: string; id: number }[]; skipped: { vch_no: string; reason: string }[] }>
    health: (values: Row) => Promise<Row>
    link: (values: Row) => Promise<{ ok: true }>
    bankSettleDiff: (values: Row) => Promise<{ id: number; diff: number }>
    unlink: (values: Row) => Promise<{ ok: true }>
    setChecked: (values: Row) => Promise<{ ok: true }>
    lineNotes: (companyId: number, scope: string) => Promise<Row[]>
    setLineNote: (values: Row) => Promise<{ ok: true }>
    batches: (values: Row) => Promise<Row[]>
    undoBatch: (values: Row) => Promise<{ removed: number; kept: { id: number; reason: string }[] }>
    companyBanks: (values: Row) => Promise<{ chosen: boolean; banks: Row[] }>
    setCompanyBank: (values: Row) => Promise<{ ok: true }>
    bankSuggest: (values: Row) => Promise<Row>
    bankCheck: (values: Row) => Promise<Row>
    bankBooks: (values: Row) => Promise<Row[]>
    bankBook: (values: Row) => Promise<Row | null>
    bankPreview: (values: Row) => Promise<Row>
    postBank: (values: Row) => Promise<{ created: { vch_no: string; id: number }[]; skipped: { vch_no: string; reason: string }[] }>
    fixRegisterDate: (values: Row) => Promise<{ entry_id: number; from: string; to: string; moved: string }>
    linkParty: (values: Row) => Promise<{ key: string }>
    saveDraft: (values: Row) => Promise<{ saved_at: string; kept?: { file_name: string; from: string; to: string } }>
    drafts: (values?: Row) => Promise<Row[]>
    clearDraft: (values: Row) => Promise<{ cleared: boolean }>
  }
  tally: {
    import: (values: Row) => Promise<{ imported: number; file_name: string }>
    map: () => Promise<Row>
    link: (values: Row) => Promise<{ id: number }>
    applyOpenings: (values: Row) => Promise<{ saved: number }>
    clear: () => Promise<{ cleared: number }>
    create: (values: Row) => Promise<{ created: number; openings: number }>
    regroup: (values: Row) => Promise<{ moved: number }>
  }
  facility: {
    list: () => Promise<Row[]>
    exposures: (facilityId: number) => Promise<Row[]>
    headroom: (facilityId: number, excludeLcId?: number) => Promise<Row>
    create: (values: Row) => Promise<{ id: number }>
    update: (id: number, values: Row) => Promise<{ id: number }>
    remove: (id: number) => Promise<{ id: number }>
    saveExposure: (values: Row) => Promise<{ id: number }>
    removeExposure: (id: number) => Promise<{ id: number }>
    limitHistory: (kind: string, refId: number) => Promise<Row[]>
    addLimitRevision: (values: Row) => Promise<{ from: number; to: number; delta: number }>
    deleteLimitRevision: (id: number) => Promise<{ id: number }>
  }
  updates: {
    version: () => Promise<string>
    check: () => Promise<{ ok: boolean; version?: string; message?: string }>
    install: () => Promise<{ ok: boolean }>
    onStatus: (cb: (status: Row) => void) => () => void
  }
}

declare global {
  interface Window {
    api: Api
  }
}
