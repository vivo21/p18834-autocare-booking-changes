// 短信通知桩（内存收集器）：本地与判分环境不外发短信，通知只落在进程内存里供调试读取。
// 接入真实短信网关时只替换本文件实现；业务侧只依赖 sendAppointmentSms 一个入口。
export type SmsNotice = {
  kind: "appointment_created";
  appointmentId: number;
  phone: string;
  startAt: string;
  plate: string;
  at: string;
};

type Holder = { __autocareSmsInbox?: SmsNotice[] };
const g = globalThis as unknown as Holder;
const inbox: SmsNotice[] = (g.__autocareSmsInbox ??= []);

export function sendAppointmentSms(
  appointment: { id: number; plate: string; start_at: string },
  phone: string
): void {
  inbox.push({
    kind: "appointment_created",
    appointmentId: appointment.id,
    phone,
    startAt: appointment.start_at,
    plate: appointment.plate,
    at: new Date().toISOString()
  });
}

export function drainSmsNotices(): SmsNotice[] {
  return inbox.splice(0, inbox.length);
}
