#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>

int main(void) {
    @autoreleasepool {
        NSData *data = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (!source) return 1;
        CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
        CFRelease(source);
        if (!image) return 1;
        VNRecognizeTextRequest *request = [VNRecognizeTextRequest new];
        request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        request.usesLanguageCorrection = YES;
        if (@available(macOS 13.0, *)) request.automaticallyDetectsLanguage = YES;
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        NSError *error = nil;
        BOOL ok = [handler performRequests:@[request] error:&error];
        CGImageRelease(image);
        if (!ok) return 1;
        NSMutableArray<NSString *> *lines = [NSMutableArray array];
        double total = 0;
        for (VNRecognizedTextObservation *observation in request.results) {
            VNRecognizedText *candidate = [observation topCandidates:1].firstObject;
            if (candidate) { [lines addObject:candidate.string]; total += candidate.confidence; }
        }
        id confidence = lines.count ? @(total / lines.count) : [NSNull null];
        NSDictionary *output = @{@"text": [lines componentsJoinedByString:@"\n"], @"confidence": confidence, @"engine": @"Apple Vision"};
        NSData *json = [NSJSONSerialization dataWithJSONObject:output options:0 error:&error];
        if (!json) return 1;
        [[NSFileHandle fileHandleWithStandardOutput] writeData:json];
    }
    return 0;
}
