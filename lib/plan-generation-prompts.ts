import { z } from "zod";
import { getTripHardTimeConstraints } from "./trip-hard-constraints";
import type { RequestSnapshot } from "./trip-request";
import { confirmedRequestBudgetLimit } from "./budget-limit";
import { planDayOutputSchema } from "./plan-generation-contract";
import { dayEventAllowance, MAX_DAY_EVENTS, skeletonOutputSchema, type PlanDayBoundary, type PlanningSkeletonV1 } from "./plan-skeleton";

const practicalGuide = `保留起止时刻、跨日信息、具体地点和新地点 WGS84 建议坐标。单节点 note 约80–120字，只写可执行干货：具体站点/换乘、入口与游览顺序、用餐、回酒店方式或一条雨天备选，按节点挑选相关要点。anchorNotes 也遵守此限制；已有说明足够时不重复补写。禁止输出“冻结节点”“冻结锚点”“骨架节点”“coreAnchors”等系统内部术语。不要逐节点复读“以当天公告为准、未核验预约要求”或“该段不是返程城际交通，费用仅为市内接驳估算”等免责声明，通用复核事项统一放入去重后的 pendingItems。价格是估算，不得声称已核验/付款/确认。寺庙、博物馆优先日间，夜场需依据。中午抵达先寄存并在14:30前午餐。高铁返程倒推接驳，建议到站后预留45–75分钟安检候车，避免提前3小时干等；已确认车票时刻不能改。返程跨18:00–20:00必须安排发车前简餐或途中外带晚餐，并写明餐费。exposure/effort 如实填写，未知为null。`;
const executionGuide = `内容必须便于实际出门执行。餐饮、茶馆、咖啡馆、景点和核心体验优先写具体、现实存在且口碑稳妥的店名或场所名，避免“周边餐饮区”“本地菜馆”“茶馆片区”“附近小吃店”等占位说法；可在 note 给同片区一个备选。住宿写具体街巷/片区，并给1–2家参考风格酒店名。所有店名与住宿均为 AI 建议候选，不得声称已核验、已预约或已付款；把营业时间、价格及预约要求统一写入去重的 pendingItems，提示出发前核对。
每个完整游览日（11:00–14:30 在目的地活动）必须安排一顿午餐（meal），避免从上午一路饿到傍晚。跨日行程避免重复游览同一条核心主街或同一景点，例如第 1 天走过西街与开元寺后，第 3 天应安排不同街巷、寺庙或滨海片区。
每条 local_transport 的 note 写具体地铁线路与站点、常见公交方向、步行距离，或打车大致时间和费用区间；未知时如实标注估算与待核对，不要只写“坐公交前往”。pace=relaxed 时，建议单程市内/周边通勤不超过60分钟、单日累计不超过150分钟。远郊单程超过1.5小时，优先安排当晚住在该片区，否则改为更近的安静替代点。退房或取行李后前往高铁站/机场，建议到站候车45–75分钟，避免在站边长时间空等。`;
const costGuide = `费用整数分；amount.kind=unit 表示单价，total 表示整组合计，区间保留 minCents/maxCents，免费为0，未知均为null。数量、币种、版本与兼容金额由代码计算。每人价按确认人数，按房晚价按 ceil(人数/2) 房计算。普通单事件省略 coverage；只有同一笔真实消费才用相同 coverage.key 或 segmentKey，共享 eventKeys 用当日 key 或 dN.key。全局住宿与交通覆盖由代码生成，日内费用不能再次覆盖全局锚点。不同方向、不同时间的接驳必须独立。空费用数组仅用于确实由别的费用覆盖的事件。不得输出长ID、日期、dayNumber（骨架交通除外）、coordinateSystem、suggestedDurationSeconds、costDraftCents、costStatus、quantity、用户确认或地点选择字段。`;
function requestContext(snapshot: RequestSnapshot, originalRequest: string) {
  return `已确认需求及字段来源是规划依据：${JSON.stringify(snapshot)}\n确认前原话仅为背景：${originalRequest}\n硬时刻及事实关联：${JSON.stringify(getTripHardTimeConstraints(snapshot))}\n${practicalGuide}\n${executionGuide}\n${costGuide}`;
}

export function planningSkeletonPrompt(snapshot: RequestSnapshot, originalRequest: string) {
  return `${requestContext(snapshot, originalRequest)}
先规划全程骨架。days 按日期升序逐日输出，日期由代码注入。住宿只是规划基点，不能生成 accommodationSelection、placeId 或确认状态。
stays 是可复用的住宿地点建议；days.stay 指定当晚入住/休息时段，endsNextDay 明确跨夜。住宿 endTime 优先填实际休息结束时刻，酒店退房截止写在 note；若填的是次日退房时刻，代码会把休息占用截至次日 startTime，并保留退房上下文，早餐或外出不必等退房。相邻日 startTime 不得早于夜车到达时刻。每个非末日晚间恰好一个住宿或跨夜交通；夜车的 key 写入 overnightTransportKey，不重复住宿。末日不得过夜。同一 stay key 只覆盖连续夜晚。
transportAnchors 冻结去返程和已知城际交通，首日 departure_transport 与末日 return_transport 各一次；硬事实的 transportLegId 原样使用，代码关联原 eventId。中途夜车用 local_transport 与 endsNextDay=true。
transportAnchors[].dayNumber 必填，为从 1 开始的正整数，范围 1..N（N 为本次行程总天数），不要写日期、字符串或 null。字段示意：去程 {"type":"departure_transport","dayNumber":1}，返程 {"type":"return_transport","dayNumber":N}；实际输出时将 N 替换为总天数整数，其余交通使用实际出发日序。
days 给出区域、动线、必须落实的 coreAnchors、可安排时段、日内 budgetCents 和建议事件总数 eventLimit。eventLimit 包含已冻结交通、住宿节点；新增活动/餐饮/接驳的建议数 = eventLimit 减去当天冻结节点数，不是可新增额度或硬红线。每天细化时段可以包含冻结锚点，但细化事件不能占用这些时段。合理分配建议总数，为必要接驳留余量；单日含冻结节点最多 ${MAX_DAY_EVENTS} 个，全程最终合并最多240个，不得为了凑数拆碎或删除必要安排。
coreAnchors 每项只写一个规范核心地名（如“坡子街”“太平街”“五一广场”“橘子洲”）或无地名的必要体验短语。不要加“核心/必游/建议”、括号修饰、时段、游览动作或长句；不同地名拆成不同数组项，游览顺序和细节放 route。常规退房寄存、已有往返交通不必列入。核心体验可由合理事件类型或当日已有交通/住宿落实，不限定 activity。
预算硬上限为 ${confirmedRequestBudgetLimit(snapshot) ?? "未设定"} 分，由代码注入，禁止修改。全局住宿与交通区间上限 + 每日 budgetCents 之和不得超过它。budgetCents 仅用于扣除全局住宿交通之后的游览、餐饮、接驳等。雨天与体力条件纳入动线。
用户未设定硬预算上限时，budgetCents 只是规划参考估算，不是单日硬拦截额度；有硬上限时须严格分配并遵守。
住宿默认 billing=per_night，每晚独立记账；只有明确整段连住账单才用 whole_stay。全局住宿费用只允许 accommodation 类别，交通只允许 transport/local_transport；不填写 coverage，由代码生成独立账单及入住区间。保留实用住宿/交通 note。pendingItems 全程最终去重后不能超过24项。
输出契约：${JSON.stringify(z.toJSONSchema(skeletonOutputSchema, { io: "output" }))}`;
}

export function planningDayPrompt(input: {
  requestSnapshot: RequestSnapshot; originalRequest: string; skeleton: PlanningSkeletonV1; dayNumber: number;
  boundary: PlanDayBoundary; existingDay?: unknown; protectedContext?: unknown; feedback?: string;
}) {
  const day = input.skeleton.days[input.dayNumber - 1];
  const allowance = dayEventAllowance(day.eventLimit, input.boundary.anchors.length);
  return `${requestContext(input.requestSnapshot, input.originalRequest)}
仅细化第 ${input.dayNumber} 天。当天区域/动线/核心锚点/日内预算与建议事件总数：${JSON.stringify(day)}
明确免费才填0并在 basis 写明免费项目；行李寄存、茶饮补水、观光车、雨天打车等未定价项目填null，并写“按需自理/未计入费用”；步行免费不代表备选打车免费。pendingItems 按具体对象合并交通购票、住宿寄存、开放预约和天气复核，不重复骨架已有待办。相同对象有新要点时合并说明，保留最早办理日期。
本天已含 ${allowance.frozenCount} 个冻结节点，骨架建议总数 ${day.eventLimit} 个；events 建议再安排 ${allowance.suggestedNewMin}～${allowance.suggestedNewMax} 个实用节点。建议数是节奏参考，必要接驳或餐饮略超建议可保留；当天新增与冻结节点合计允许上限 ${allowance.hardLimit} 个，全程最终合并最多240个。不得重复冻结节点或为了凑数拆碎安排。
精简全程骨架：${JSON.stringify({ budget: input.skeleton.budget, stays: input.skeleton.stays.map(({ key, locationName, destinationContext }) => ({ key, locationName, destinationContext })), days: input.skeleton.days.map(({ dayNumber, date, region, route, coreAnchors }) => ({ dayNumber, date, region, route, coreAnchors })) })}
冻结边界（当日 anchors 与前夜 previousNight 分开）：${JSON.stringify(input.boundary)}
events 只输出当天新增活动、餐饮、接驳、退房准备、休息等；不得重复输出住宿、去返程或冻结城际交通，禁止重复计入全局住宿与往返大交通账单。全局锚点由代码插入，可用 anchorNotes 补全其攻略并按需覆盖坐标/行政区建议，但不得改时刻、地点名称或费用。anchorNotes 通常使用当日 anchors 的 key；前夜住宿 previousNight 的 key 仅可补充退房攻略，将合并到前夜住宿说明，不改坐标或计费。退房准备使用独立 preparation 事件和局部 key，note 可提及前夜酒店；generatedCosts.coverage 不得引用 anchor:key。previousNight.stayCheckoutTime 是酒店退房上下文，不能把它当作必须留在酒店的释放时刻；早餐与外出可在此之前，夜车则必须等到达后再安排。
所有新地点给出建议坐标。当天事件必须在 startTime/endTime 内，避开冻结交通与住宿休息；跨日仅由骨架定义。日内 key 必须唯一，不同日可同名；费用 eventKeys 必须包含所属事件 key，当日引用必须真实存在，跨日用 dN.key 并在合并时核验。交通关联与每次独立接驳费用不能混同。coreAnchors 的完整核心意图须落实到相应事件 title/locationName/note，可用 preparation、meal、local_transport 等合理类型，也可按动线拆分为多个节点；允许标点、连接词、行李寄存/寄存行李等表达差异，不能仅保留部分意图。已由当日冻结锚点满足的核心安排无需重复生成。events 必须包含合理的当日实质安排，不能仅有冻结交通/住宿，也不能只写准备和休息。
日内预算规则：${confirmedRequestBudgetLimit(input.requestSnapshot) === null ? "用户未设硬上限，budgetCents 仅作估算参考，合理略超不构成校验失败。" : "用户有硬预算，日内费用区间上限不得超过 budgetCents。"}
${input.existingDay ? `原当天方案（局部重生成参考）：${JSON.stringify(input.existingDay)}` : ""}
${input.protectedContext ? `受保护上下文，不能覆盖：${JSON.stringify(input.protectedContext)}` : ""}
${input.feedback ? `需要处理的反馈：${input.feedback}` : ""}
输出契约：${JSON.stringify(z.toJSONSchema(planDayOutputSchema, { io: "output" }))}`;
}
