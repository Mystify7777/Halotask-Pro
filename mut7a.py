import subprocess,shutil
T='tests/myWork.routes.test.ts tests/projects.structure.test.ts tests/projects.flag.test.ts'
M=[
 ('no createdAt ordering','src/utils/myWork.ts',"if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;",""),
 ('task closed included','src/services/projectTasks.ts',"status: 'open', deletedAt: null })\n    .select('projectId title","deletedAt: null })\n    .select('projectId title"),
 ('task deleted included','src/services/projectTasks.ts',"status: 'open', deletedAt: null })\n    .select('projectId title","status: 'open' })\n    .select('projectId title"),
 ('task projection dropped','src/services/projectTasks.ts',"\n    .select('projectId title priority dueDate dueTime createdAt')",""),
]
surv=[]
for name,f,a,b in M:
    s=open(f).read()
    if a not in s: print('NOT FOUND',name); surv.append(name); continue
    shutil.copy(f,f+'.bak'); open(f,'w').write(s.replace(a,b,1))
    r=subprocess.run('npx vitest run '+T+' 2>&1 | grep -E "Tests +"',shell=True,capture_output=True,text=True).stdout
    shutil.move(f+'.bak',f)
    ok=' failed' in r
    print(('CAUGHT ' if ok else 'SURVIVED ')+name,flush=True)
    if not ok: surv.append(name)
print('survivors',surv)
