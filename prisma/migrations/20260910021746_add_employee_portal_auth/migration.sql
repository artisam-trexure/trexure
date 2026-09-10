-- CreateTable
CREATE TABLE "EmployeeUser" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "activationTokenHash" TEXT,
    "activationExpiresAt" TIMESTAMP(3),
    "activatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeSession" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeUserId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "userAgent" TEXT,

    CONSTRAINT "EmployeeSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeUser_employeeId_key" ON "EmployeeUser"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeUser_activationTokenHash_key" ON "EmployeeUser"("activationTokenHash");

-- CreateIndex
CREATE INDEX "EmployeeUser_tenantId_idx" ON "EmployeeUser"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeUser_tenantId_email_key" ON "EmployeeUser"("tenantId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeSession_tokenHash_key" ON "EmployeeSession"("tokenHash");

-- CreateIndex
CREATE INDEX "EmployeeSession_employeeUserId_idx" ON "EmployeeSession"("employeeUserId");

-- CreateIndex
CREATE INDEX "EmployeeSession_tenantId_idx" ON "EmployeeSession"("tenantId");

-- AddForeignKey
ALTER TABLE "EmployeeUser" ADD CONSTRAINT "EmployeeUser_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeSession" ADD CONSTRAINT "EmployeeSession_employeeUserId_fkey" FOREIGN KEY ("employeeUserId") REFERENCES "EmployeeUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
