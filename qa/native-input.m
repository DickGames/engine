// macOS integration helper. Keyboard events are confined to the test PID.
#import <Cocoa/Cocoa.h>
#include <unistd.h>
int main(int argc,char **argv){
  if(argc<2)return 2;
  @autoreleasepool {
    pid_t pid=atoi(argv[1]);
    if(argc>2 && strcmp(argv[2],"info")!=0){
      CGKeyCode key=(CGKeyCode)atoi(argv[2]);
      for(int down=1;down>=0;down--){
        CGEventRef event=CGEventCreateKeyboardEvent(NULL,key,down);
        CGEventPostToPid(pid,event); CFRelease(event);
        int hold=argc>3 ? MAX(1,MIN(atoi(argv[3]),2000)) : 45;
        usleep(down ? hold*1000 : 45000);
      }
    } else {
      NSArray *items=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly,kCGNullWindowID));
      for(NSDictionary *item in items){
        if([item[(id)kCGWindowOwnerPID] intValue]==pid && [item[(id)kCGWindowLayer] intValue]==0){
          NSString *title=item[(id)kCGWindowName];
          if(!title)continue;
          if(argc>2) printf("%d\n",[item[(id)kCGWindowNumber] intValue]);
          else puts(title.UTF8String);
          break;
        }
      }
    }
  }
}
