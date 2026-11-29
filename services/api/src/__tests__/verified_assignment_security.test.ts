import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { withTenantTransaction } from '../db/tenantContext';

describe('verified appointment assignment boundary (real PostgreSQL and restricted HTTP)', () => {
  const ownerUrl = process.env.DATABASE_URL!;
  const owner = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
  let runtime: PrismaClient;
  let httpApp: any;
  let httpDb: PrismaClient;
  const evidence: any[] = [];
  const password = `Synthetic-${crypto.randomUUID()}-Aa1!`;
  let passwordHash: string;
  const context = (actor: string, patient: string, practiceId?: string) => ({userId: actor, patientId: patient, practiceId});
  const user = async (clinician = false) => owner.user.create({data:{
    email: `assignment-${crypto.randomUUID()}@example.test`, passwordHash, isClinician: clinician, isActive: true,
    profile: {create:{fullName:'Synthetic assignment security fixture'}},
  }});
  const pair = async () => ({patient: await user(), doctor: await user(true)});
  const booking = (patientId: string, doctorId: string, bookedById = patientId) => ({
    patientId, doctorId, bookedById, scheduledAt: new Date(Date.now()+86_400_000), reason:'Synthetic security regression', status:'REQUESTED',
  });
  async function token(account: {email: string}) {
    const response = await request(httpApp).post('/api/auth/login').send({email:account.email,password});
    expect(response.status).toBe(200);
    return response.body.token as string;
  }
  async function sqlDenied(label: string, operation: () => Promise<unknown>) {
    try { await operation(); throw new Error('UNEXPECTED SQL ALLOW'); }
    catch (error: any) {
      expect(error.message).toMatch(/42501|row.level security|permission denied|immutable|authorized|consent/i);
      evidence.push({label, result:'DENIED',sqlstate:error.meta?.code || String(error.message).match(/code: "([0-9A-Z]+)"/)?.[1] || null,message:'PostgreSQL rejected unauthorized operation'});
    }
  }
  beforeAll(async () => {
    const url = new URL(ownerUrl);
    expect(url.hostname).toBe('127.0.0.1'); expect(url.pathname).toBe('/aarogyadamu_test');
    passwordHash = await bcrypt.hash(password,10);
    url.username='aarogyadamu_app'; url.password=process.env.APP_RUNTIME_DB_PASSWORD || 'AarogyaAppRuntime2026!';
    runtime = new PrismaClient({datasources:{db:{url:url.toString()}}});
    process.env.DATABASE_URL=url.toString();
    try {
      httpApp = require('../server').app;
      httpDb = require('../db/prisma').basePrisma;
      const rows = await httpDb.$queryRawUnsafe<any[]>('SELECT current_user AS role');
      expect(rows[0].role).toBe('aarogyadamu_app');
    } finally {process.env.DATABASE_URL=ownerUrl;}
  });
  afterAll(async () => {
    if (process.env.RELEASE_EVIDENCE_DIR) {
      fs.mkdirSync(process.env.RELEASE_EVIDENCE_DIR,{recursive:true});
      fs.writeFileSync(path.join(process.env.RELEASE_EVIDENCE_DIR,'assignment-security.json'),JSON.stringify(evidence,null,2));
    }
    await runtime?.$disconnect(); await httpDb?.$disconnect(); await owner.$disconnect();
  });

  test('runtime role and effective assignment policies reject direct self-assignment, activation and transfer', async () => {
    const {patient,doctor}=await pair(); const other=await user();
    const practice=await owner.practice.create({data:{name:'Synthetic security practice',slug:crypto.randomUUID(),registrationNumber:'SYNTHETIC'}});
    await owner.practiceMembership.create({data:{practiceId:practice.id,userId:doctor.id,role:'DOCTOR'}});
    const ctx=context(doctor.id,patient.id,practice.id);
    const roles=await runtime.$queryRawUnsafe<any[]>('SELECT current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user');
    expect(roles[0]).toMatchObject({role:'aarogyadamu_app',rolsuper:false,rolbypassrls:false});
    const policies=await owner.$queryRawUnsafe<any[]>(`SELECT policyname,cmd FROM pg_policies WHERE tablename='DoctorPatientAssignment'`);
    expect(policies).toEqual([{policyname:'assignment_read',cmd:'SELECT'}]);
    await sqlDenied('practice peer INSERT ACTIVE',()=>withTenantTransaction(runtime,ctx,tx=>tx.doctorPatientAssignment.create({data:{doctorId:doctor.id,patientId:patient.id,status:'ACTIVE'}})));
    const pending=await owner.doctorPatientAssignment.create({data:{doctorId:doctor.id,patientId:patient.id,status:'PENDING'}});
    const activated=await withTenantTransaction(runtime,ctx,tx=>tx.doctorPatientAssignment.updateMany({where:{id:pending.id},data:{status:'ACTIVE'}}));
    expect(activated.count).toBe(0); evidence.push({label:'direct UPDATE ACTIVE',affectedRows:0});
    await owner.doctorPatientAssignment.update({where:{id:pending.id},data:{status:'ACTIVE'}});
    const transfer=await withTenantTransaction(runtime,ctx,tx=>tx.doctorPatientAssignment.updateMany({where:{id:pending.id},data:{patientId:other.id}}));
    expect(transfer.count).toBe(0); evidence.push({label:'direct transfer',affectedRows:0});
    expect((await owner.doctorPatientAssignment.findUniqueOrThrow({where:{id:pending.id}})).patientId).toBe(patient.id);
  });

  test('patient request grants no access until the matching target clinician accepts it',async()=>{
    const {patient,doctor}=await pair(); const peer=await user(true);
    const appt=await withTenantTransaction(runtime,context(patient.id,patient.id),tx=>tx.appointment.create({data:booking(patient.id,doctor.id)}));
    expect(appt.authorizationKind).toBe('PATIENT'); expect(appt.initiatedById).toBe(patient.id);
    expect(await owner.doctorPatientAssignment.count({where:{patientId:patient.id}})).toBe(0);
    const denied=await withTenantTransaction(runtime,context(peer.id,patient.id),tx=>tx.appointment.updateMany({where:{id:appt.id},data:{status:'CONFIRMED'}}));
    expect(denied.count).toBe(0);
    await withTenantTransaction(runtime,context(doctor.id,patient.id),tx=>tx.appointment.update({where:{id:appt.id},data:{status:'CONFIRMED'}}));
    expect(await owner.doctorPatientAssignment.findMany({where:{patientId:patient.id}})).toEqual([expect.objectContaining({doctorId:doctor.id,status:'ACTIVE'})]);
  });

  test('appointment identity and provenance are immutable even through direct SQL',async()=>{
    const {patient,doctor}=await pair(); const other=await user(); const peer=await user(true);
    const appt=await withTenantTransaction(runtime,context(patient.id,patient.id),tx=>tx.appointment.create({data:booking(patient.id,doctor.id)}));
    for(const data of [{patientId:other.id},{doctorId:peer.id},{bookedById:doctor.id},{initiatedById:doctor.id},{authorizationKind:'PATIENT' ,authorizationConsentId:'forged'},{authorizedAt:new Date(0)}]) {
      await sqlDenied(`immutable ${Object.keys(data).join(',')}`,()=>withTenantTransaction(runtime,context(doctor.id,patient.id),tx=>tx.appointment.update({where:{id:appt.id},data})));
    }
  });

  test.each(['VIEW_APPOINTMENTS','REVOKED','EXPIRED','MANAGE_CONSULTATIONS'])('caregiver scheduling requires current scoped consent: %s',async(scope)=>{
    const {patient,doctor}=await pair(); const caregiver=await user();
    const consent=await owner.caregiverConsent.create({data:{patientId:patient.id,caregiverEmail:caregiver.email,caregiverName:'Synthetic caregiver',relationship:'OTHER',status:scope==='REVOKED'?'REVOKED':'ACTIVE',expiresAt:scope==='EXPIRED'?new Date(0):null,permissions:JSON.stringify([scope==='VIEW_APPOINTMENTS'?'VIEW_APPOINTMENTS':'MANAGE_CONSULTATIONS'])}});
    const make=()=>withTenantTransaction(runtime,context(caregiver.id,patient.id),tx=>tx.appointment.create({data:booking(patient.id,doctor.id,caregiver.id)}));
    if(scope!=='MANAGE_CONSULTATIONS') {await sqlDenied(`caregiver ${scope}`,make);return;}
    const appt=await make(); expect(appt.authorizationConsentId).toBe(consent.id);
    await withTenantTransaction(runtime,context(doctor.id,patient.id),tx=>tx.appointment.update({where:{id:appt.id},data:{status:'CONFIRMED'}}));
    expect(await owner.doctorPatientAssignment.count({where:{patientId:patient.id,doctorId:doctor.id,status:'ACTIVE'}})).toBe(1);
  });

  test('revocation after request prevents acceptance and rolls back appointment status',async()=>{
    const {patient,doctor}=await pair(); const caregiver=await user();
    const consent=await owner.caregiverConsent.create({data:{patientId:patient.id,caregiverEmail:caregiver.email,caregiverName:'Synthetic caregiver',relationship:'OTHER',status:'ACTIVE',permissions:'["MANAGE_CONSULTATIONS"]'}});
    const appt=await withTenantTransaction(runtime,context(caregiver.id,patient.id),tx=>tx.appointment.create({data:booking(patient.id,doctor.id,caregiver.id)}));
    await owner.caregiverConsent.update({where:{id:consent.id},data:{status:'REVOKED'}});
    await sqlDenied('revoked original provenance',()=>withTenantTransaction(runtime,context(doctor.id,patient.id),tx=>tx.appointment.update({where:{id:appt.id},data:{status:'CONFIRMED'}})));
    expect((await owner.appointment.findUniqueOrThrow({where:{id:appt.id}})).status).toBe('REQUESTED');
    expect(await owner.doctorPatientAssignment.count({where:{patientId:patient.id}})).toBe(0);
  });

  test('clinician cannot forge a patient booking or call staging provisioning or trigger functions',async()=>{
    const {patient,doctor}=await pair(); const ctx=context(doctor.id,patient.id);
    await sqlDenied('forged patient booker',()=>withTenantTransaction(runtime,ctx,tx=>tx.appointment.create({data:booking(patient.id,doctor.id)})));
    await sqlDenied('clinician manufactured booking',()=>withTenantTransaction(runtime,ctx,tx=>tx.appointment.create({data:booking(patient.id,doctor.id,doctor.id)})));
    await sqlDenied('ordinary clinician staging function',()=>withTenantTransaction(runtime,ctx,tx=>tx.$executeRaw`SELECT public.provision_staging_assignment(${doctor.id},${patient.id})`));
    await sqlDenied('direct activation function',()=>withTenantTransaction(runtime,ctx,tx=>tx.$queryRawUnsafe('SELECT public.activate_assignment_on_acceptance()')));
    await runtime.$transaction(async tx=>{
      await tx.$executeRawUnsafe("SELECT set_config('app.current_user_id',$1,true),set_config('app.is_system_worker','STAGING_BOOTSTRAP_WORKER',true)",doctor.id);
      expect(await tx.doctorPatientAssignment.count({where:{patientId:patient.id}})).toBe(0);
    });
  });

  test.each(['VIEW_APPOINTMENTS','MANAGE_CONSULTATIONS'])('restricted HTTP caregiver scheduling scope: %s',async(scope)=>{
    const {patient,doctor}=await pair(); const caregiver=await user();
    await owner.caregiverConsent.create({data:{patientId:patient.id,caregiverEmail:caregiver.email,caregiverName:'Synthetic caregiver',relationship:'OTHER',status:'ACTIVE',permissions:JSON.stringify([scope])}});
    const caregiverToken=await token(caregiver);
    const response=await request(httpApp).post('/api/coordination/appointments').set('Authorization',`Bearer ${caregiverToken}`)
      .send({patientId:patient.id,doctorId:doctor.id,scheduledAt:new Date(Date.now()+86_400_000).toISOString(),reason:'Synthetic caregiver request'});
    evidence.push({label:`HTTP caregiver ${scope}`,status:response.status});
    expect(response.status).toBe(scope==='MANAGE_CONSULTATIONS'?201:403);
  });

  test('caregiver cannot expand pending consent while accepting it',async()=>{
    const patient=await user();const caregiver=await user();
    const consent=await owner.caregiverConsent.create({data:{patientId:patient.id,caregiverEmail:caregiver.email,caregiverName:'Synthetic caregiver',relationship:'OTHER',status:'PENDING',permissions:'["VIEW_APPOINTMENTS"]'}});
    await sqlDenied('caregiver expands pending consent',()=>withTenantTransaction(runtime,context(caregiver.id,patient.id),tx=>tx.caregiverConsent.update({where:{id:consent.id},data:{status:'ACTIVE',permissions:'["MANAGE_CONSULTATIONS"]'}})));
  });

  test('CGM GET requests are read-only through the restricted HTTP runtime',async()=>{
    const patient=await user();const patientToken=await token(patient);
    const before=[await owner.cgmDeviceConnection.count({where:{patientId:patient.id}}),await owner.cgmGlucoseReading.count({where:{patientId:patient.id}})];
    for(const endpoint of ['devices','readings','metrics','fhir/observations']){
      const response=await request(httpApp).get(`/api/cgm/${endpoint}`).set('Authorization',`Bearer ${patientToken}`);
      evidence.push({label:`HTTP CGM GET ${endpoint}`,status:response.status});expect(response.status).toBe(200);
    }
    expect([await owner.cgmDeviceConnection.count({where:{patientId:patient.id}}),await owner.cgmGlucoseReading.count({where:{patientId:patient.id}})]).toEqual(before);
  });

  test('unassigned practice peer has no profile, document, CGM or audit access',async()=>{
    const {patient,doctor}=await pair(); const peer=await user(true);
    const practice=await owner.practice.create({data:{name:'Synthetic peers',slug:crypto.randomUUID(),registrationNumber:'SYNTHETIC'}});
    await owner.practiceMembership.createMany({data:[doctor,peer].map(u=>({practiceId:practice.id,userId:u.id,role:'DOCTOR'}))});
    await owner.doctorPatientAssignment.create({data:{patientId:patient.id,doctorId:doctor.id,status:'ACTIVE'}});
    const doc=await owner.healthDocument.create({data:{userId:patient.id,title:'Synthetic peer isolation',category:'LAB_REPORT'}});
    const ctx=context(peer.id,patient.id,practice.id);
    const visible=await withTenantTransaction(runtime,ctx,async tx=>({profiles:await tx.patientProfile.count({where:{userId:patient.id}}),documents:await tx.healthDocument.count({where:{id:doc.id}}),audits:await tx.auditLog.count({where:{userId:patient.id}})}));
    expect(visible).toEqual({profiles:0,documents:0,audits:0});
    await sqlDenied('peer document INSERT',()=>withTenantTransaction(runtime,ctx,tx=>tx.healthDocument.create({data:{userId:patient.id,title:'Denied',category:'LAB_REPORT'}})));
    expect((await withTenantTransaction(runtime,ctx,tx=>tx.healthDocument.updateMany({where:{id:doc.id},data:{title:'Denied'}}))).count).toBe(0);
    expect((await withTenantTransaction(runtime,ctx,tx=>tx.healthDocument.deleteMany({where:{id:doc.id}}))).count).toBe(0);
    await sqlDenied('audit UPDATE',()=>withTenantTransaction(runtime,ctx,tx=>tx.auditLog.updateMany({where:{userId:patient.id},data:{action:'DENIED'}})));
    await sqlDenied('audit DELETE',()=>withTenantTransaction(runtime,ctx,tx=>tx.auditLog.deleteMany({where:{userId:patient.id}})));
  });

  test('restricted HTTP: patient requests, target confirms, and practice peer finalization is denied',async()=>{
    const {patient,doctor}=await pair(); const peer=await user(true);
    const practice=await owner.practice.create({data:{name:'Synthetic HTTP',slug:crypto.randomUUID(),registrationNumber:'SYNTHETIC'}});
    await owner.practiceMembership.createMany({data:[doctor,peer].map(u=>({practiceId:practice.id,userId:u.id,role:'DOCTOR'}))});
    const patientToken=await token(patient),doctorToken=await token(doctor),peerToken=await token(peer);
    const created=await request(httpApp).post('/api/coordination/appointments').set('Authorization',`Bearer ${patientToken}`).send({doctorId:doctor.id,scheduledAt:new Date(Date.now()+86_400_000).toISOString(),reason:'Synthetic HTTP request'});
    evidence.push({label:'HTTP patient request',status:created.status}); expect(created.status).toBe(201);
    const accepted=await request(httpApp).patch(`/api/coordination/appointments/${created.body.appointment.id}/status`).set('Authorization',`Bearer ${doctorToken}`).send({status:'CONFIRMED'});
    evidence.push({label:'HTTP target accepts',status:accepted.status});expect(accepted.status).toBe(200);
    const manufactured=await request(httpApp).post('/api/coordination/appointments').set('Authorization',`Bearer ${peerToken}`).send({patientId:patient.id,scheduledAt:new Date(Date.now()+2*86_400_000).toISOString(),reason:'Synthetic denied request'});
    evidence.push({label:'HTTP unassigned clinician books',status:manufactured.status});expect(manufactured.status).toBe(403);
    const input={patientId:patient.id,chiefComplaint:'Synthetic review',diagnoses:[{code:'Z00.0',display:'Synthetic evaluation fixture',category:'CONFIRMED'}],prescriptions:[],labOrders:[]};
    const denied=await request(httpApp).post('/api/consultations/workspace/finalize').set('Authorization',`Bearer ${peerToken}`).send(input);
    evidence.push({label:'HTTP peer finalization',status:denied.status});expect(denied.status).toBe(403);
    const finalized=await request(httpApp).post('/api/consultations/workspace/finalize').set('Authorization',`Bearer ${doctorToken}`).send(input);
    evidence.push({label:'HTTP assigned finalization',status:finalized.status});expect(finalized.status).toBe(201);
    expect(finalized.body.consultationNote.status).toBe('APPROVED');
  });
});
