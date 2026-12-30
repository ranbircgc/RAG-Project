export const docx=Buffer.from('UEsDBBQAAAAIAGlenF3mdcR+0gAAAIsBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbH2QvVLDMAzHX8XnlasVGBh6SToAKzD0BXSOkvjw11luad++Sls6cIVR+n/8ZLebQ/BqT4Vdip1+NI3e9O32mImVKJE7Pdea1wBsZwrIJmWKooypBKwylgky2i+cCJ6a5hlsipViXdWlQ/ftK42481W9HWR9oRTyrNXLxbiwOo05e2exig77OPyirK4EI8mzh2eX+UEMGu4SFuVvwDX3Ic8ubiD1iaW+YxAXfKcywJDsLkjS/F9z5840js7SLb+05ZIsMbs4BW9uSkAXf+6H83f3J1BLAwQUAAAACABpXpxdXzOVUpUAAAAHAQAACwAAAF9yZWxzLy5yZWxzjc87DsIwDAbgq0Q+QJ0yMKCmXVi6Ii4QJW5T0TzkhNftycBAEQOjf//6LHfDw6/iRpyXGBS0jYSh70606lKD7JaURW2ErMCVkg6I2TjyOjcxUaibKbLXpY48Y9LmomfCnZR75E8DtqYYrQIebQvi/Ez0jx2naTF0jObqKZQfJ74aVdY8U1Fwj2zRvuOmsoB9h5sX+xdQSwMEFAAAAAgAaV6cXTQ7ueecAAAA0QAAABEAAAB3b3JkL2RvY3VtZW50LnhtbEWOSw7CMAxEr2LlAE0BiUXVzwkQGy4QEtMENR/ZKYXbk5QFmzeyxp5xP739Ai8kdjEM4tC0Yhr7rTNRrx5DhmIH7rZB2JxTJyVri15xExOG4j0ieZXLSLPcIplEUSOzC7Nf5LFtz9IrF0SNvEfzqZoqqCKPN4twpVIN5fCJOsOi1qAtGJURHMPxBBdF2ja9rPuVtDPt/GXK/7/jF1BLAQIUAxQAAAAIAGlenF3mdcR+0gAAAIsBAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgAaV6cXV8zlVKVAAAABwEAAAsAAAAAAAAAAAAAAIABAwEAAF9yZWxzLy5yZWxzUEsBAhQDFAAAAAgAaV6cXTQ7ueecAAAA0QAAABEAAAAAAAAAAAAAAIABwQEAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAADAAMAuQAAAIwCAAAAAA==','base64');
export function pdfFixture(){
 const streams=['BT /F1 12 Tf 50 700 Td (The refrigerator is painted blue.) Tj ET','BT /F1 12 Tf 50 700 Td (The Atlas battery requires 17 cycles.) Tj ET'];
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',...streams.map(s=>'<< /Length '+Buffer.byteLength(s)+' >>\nstream\n'+s+'\nendstream')];
 let output='%PDF-1.4\n', offsets=[0];
 for(const [idx,obj] of objects.entries()){offsets.push(Buffer.byteLength(output));output+=(idx+1)+' 0 obj\n'+obj+'\nendobj\n';}
 const xref=Buffer.byteLength(output);
 output+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(i=>String(i).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 return Buffer.from(output);
}

export function scannedPdfFixture(jpeg, {native=false,width=1200,height=480}={}){
 const nativeStream=native?'BT /F1 24 Tf 40 320 Td (Printed label) Tj ET\n':'';
 const draw=nativeStream+'q 550 0 0 220 30 70 cm /Scan Do Q';
 const objects=[
 Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
 Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
 Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 400] /Resources << /XObject << /Scan 5 0 R >> /Font << /F1 6 0 R >> >> /Contents 4 0 R >>'),
 Buffer.from('<< /Length '+Buffer.byteLength(draw)+' >>\nstream\n'+draw+'\nendstream'),
 Buffer.concat([Buffer.from('<< /Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+jpeg.length+' >>\nstream\n'),jpeg,Buffer.from('\nendstream')]),
 Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')];
 let out=[Buffer.from('%PDF-1.4\n')],offsets=[0],length=out[0].length;
 for(const [i,obj] of objects.entries()){offsets.push(length);const chunk=Buffer.concat([Buffer.from((i+1)+' 0 obj\n'),obj,Buffer.from('\nendobj\n')]);out.push(chunk);length+=chunk.length;}
 out.push(Buffer.from('xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(i=>String(i).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+length+'\n%%EOF\n'));
 return Buffer.concat(out);
}
