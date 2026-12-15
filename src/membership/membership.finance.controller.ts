import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, Matches } from 'class-validator';
import { Roles } from '../auth/auth.decorators';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { success } from '../common/http/api-response';
import { MembershipFinanceService, type FinanceGranularity, type MembershipFinanceQuery } from './membership.finance';

export class MembershipFinanceQueryDto implements MembershipFinanceQuery {
  @ApiProperty({ type: String, format: 'date', description: 'Inclusive local date' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  from!: string;

  @ApiProperty({ type: String, format: 'date', description: 'Exclusive local date' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  to!: string;

  @ApiProperty({ enum: ['day', 'month', 'year'] })
  @IsIn(['day', 'month', 'year'])
  granularity!: FinanceGranularity;
}

@ApiTags('Administration')
@ApiBearerAuth('bearer')
@Controller('admin/finance/membership')
@UseGuards(AccessTokenGuard, RolesGuard)
@Roles('ADMIN')
export class MembershipFinanceController {
  constructor(private readonly finance: MembershipFinanceService) {}

  @ApiOperation({ summary: 'Membership settlement summary (ADMIN only)' })
  @ApiResponse({ status: 200, description: 'Successful response', schema: { $ref: '#/components/schemas/ApiSuccess' } })
  @ApiResponse({ status: 400, description: 'Invalid report range', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 401, description: 'Authentication required', schema: { $ref: '#/components/schemas/ApiError' } })
  @ApiResponse({ status: 403, description: 'Admin role required', schema: { $ref: '#/components/schemas/ApiError' } })
  @Get('summary')
  async summary(@Query() query: MembershipFinanceQueryDto) {
    return success(await this.finance.summary(query), 'Membership settlement summary');
  }
}
