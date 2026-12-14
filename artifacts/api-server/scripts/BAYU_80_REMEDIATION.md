# Bayu member 80 historical correction - NOT YET APPROVED FOR PROD

Evidence: payment 36 (3 Aug to 3 Sep), payment 46 (8 Sep to 8 Oct), payment 51 reuses QRIS receipt of 46 (609086145850), payment 75 is a distinct 5 Oct transaction (610057641525), and Bayu's 2 Nov receipt has QRIS number 611021030026. Merchant QRIS candidate 16 (630648744192) has an 11-second timestamp difference and remains unmatched.

Corrective order after independent bank matching: preserve original records, lock membership 80 and related payments, reverse the duplicate journal 1128 by independent compensating entries without editing the original, invalidate duplicate membership entitlement 51 and its mirrored canonical payment without refunding non-existent cash, reallocate payment 75 to 9 Oct through 9 Nov, and create a single historical booking for the 2 Nov receipt covering 10 Nov through 10 Dec. Never create another bank credit or re-confirm an existing receipt. Run checks of BizPortal journals, output VAT, check-ins and X904 entitlement before and after. Keep any dates 4-7 Sep as unpaid gap, not automatically covered.

The ordinary renewal endpoint does not support safe historical allocation. Do not use it. A dedicated correction route and real PostgreSQL integration tests are prerequisites. Keep PROD unchanged until cross-reference of payer and merchant QRIS, review, and owner release controls pass.
