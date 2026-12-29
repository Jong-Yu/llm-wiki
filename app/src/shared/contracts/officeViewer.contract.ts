import { z } from 'zod';

export const officeFormatSchema = z.enum(['docx', 'xlsx', 'pptx']);
export type OfficeFormat = z.infer<typeof officeFormatSchema>;
/** 숨은 창이 돌려준 한 쪽입니다. label은 엑셀 시트 이름입니다. */
export const officePageImageSchema = z.object({
  png: z.string().min(1),
  label: z.string().optional(),
});
export type OfficePageImage = z.infer<typeof officePageImageSchema>;
/** 숨은 창이 본체에 제공하는 두 동작입니다. 쪽 번호는 1부터 셉니다. */
export type OfficeViewer = {
  open: (format: OfficeFormat) => Promise<number>;
  render: (page: number, width: number) => Promise<OfficePageImage>;
};
