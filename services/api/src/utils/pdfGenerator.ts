/**
 * Lightweight, zero-dependency PDF 1.4 generator for readable clinical prescriptions.
 * Produces a valid multi-line PDF without external binaries or paid services.
 * Never fabricates handwritten signatures, registration numbers, or legal e-signature claims.
 */
export interface PrescriptionPdfData {
  prescriptionNumber: string;
  status: string;
  issuedAt: string;
  patientName: string;
  doctorName: string;
  clinicName?: string | null;
  facilityName?: string | null;
  notes?: string | null;
  reasonForChange?: string | null;
  items: Array<{
    medicineName: string;
    strength?: string;
    dosage: string;
    route?: string;
    frequency: string;
    duration?: string;
    quantity?: string;
    instructions?: string;
    startDate?: string;
    endDate?: string;
    refills?: number;
  }>;
}

function escapePdfText(input: string): string {
  return input
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars = 84): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length > maxChars) {
      if (current) lines.push(current);
      current = w;
    } else {
      current = (current + ' ' + w).trim();
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

export function generatePrescriptionPdfBuffer(data: PrescriptionPdfData): Buffer {
  const lines: Array<{ text: string; bold?: boolean; size?: number }> = [
    { text: 'AAROGYADAMU CLINICAL PRESCRIPTION', bold: true, size: 15 },
    { text: `${data.clinicName || 'Clinic'}${data.facilityName ? ` — ${data.facilityName}` : ''}`, size: 10 },
    { text: '------------------------------------------------------------------------------------', size: 10 },
    { text: `Prescription No: ${data.prescriptionNumber}    Status: ${data.status}`, bold: true, size: 10 },
    { text: `Issued Date: ${data.issuedAt}`, size: 10 },
    { text: `Patient: ${data.patientName}`, size: 10 },
    { text: `Prescribing Doctor: ${data.doctorName}`, size: 10 },
    { text: '------------------------------------------------------------------------------------', size: 10 },
    { text: 'MEDICATIONS:', bold: true, size: 11 },
  ];

  data.items.forEach((item, idx) => {
    const header = `${idx + 1}. ${item.medicineName}${item.strength ? ` (${item.strength})` : ''} — ${item.dosage}`;
    for (const l of wrapLine(header)) lines.push({ text: l, bold: true, size: 10 });

    const metaParts = [
      item.route ? `Route: ${item.route}` : null,
      `Frequency: ${item.frequency}`,
      item.duration ? `Duration: ${item.duration}` : null,
      item.quantity ? `Qty: ${item.quantity}` : null,
      typeof item.refills === 'number' ? `Refills: ${item.refills}` : null,
    ].filter(Boolean);
    for (const l of wrapLine(`   ${metaParts.join(' | ')}`)) lines.push({ text: l, size: 9 });

    if (item.startDate || item.endDate) {
      lines.push({
        text: `   Dates: ${item.startDate || 'Immediate'}${item.endDate ? ` to ${item.endDate}` : ''}`,
        size: 9,
      });
    }
    if (item.instructions) {
      for (const l of wrapLine(`   Instructions: ${item.instructions}`)) lines.push({ text: l, size: 9 });
    }
  });

  if (data.notes) {
    lines.push({ text: '------------------------------------------------------------------------------------', size: 10 });
    lines.push({ text: 'CLINICAL NOTES:', bold: true, size: 10 });
    for (const l of wrapLine(data.notes)) lines.push({ text: l, size: 9 });
  }

  if (data.reasonForChange) {
    lines.push({ text: `Status / Change Note: ${data.reasonForChange}`, size: 9 });
  }

  lines.push({ text: '------------------------------------------------------------------------------------', size: 10 });
  lines.push({
    text: `Electronically recorded in AarogyaDamu by ${data.doctorName} on ${data.issuedAt}.`,
    size: 8,
  });
  lines.push({
    text: 'System-generated clinical record (not a certified cryptographic/legal signature).',
    size: 8,
  });

  // Build single-page PDF content stream (sufficient for standard prescriptions, caps cleanly)
  const ops: string[] = ['BT'];
  let y = 760;
  for (const line of lines.slice(0, 52)) {
    const font = line.bold ? '/F2' : '/F1';
    const size = line.size || 10;
    ops.push(`${font} ${size} Tf`);
    ops.push(`1 0 0 1 48 ${y} Tm (${escapePdfText(line.text)}) Tj`);
    y -= size + 4;
    if (y < 48) break;
  }
  ops.push('ET');
  const stream = ops.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

